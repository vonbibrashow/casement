import { rmSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { hostOf } from '@shared/host'
import { matchOf, pageKey, passes, TUNING } from '../rank'
import { mainWords, SPACELESS } from '../text'
import type { SourceResult } from '../types'
import { choosePosts, type Post } from './feed'

export interface FeedRow {
  id: number
  url: string
  etag: string | null
  lastModified: string | null
  failures: number
}

export interface FeedVisit {
  /** Left out, the stored one stays; null clears it. The same goes for lastModified. */
  etag?: string | null
  lastModified?: string | null
  failures: number
  /** When to visit again, epoch ms. */
  nextAt: number
}

// Raise this with every change to the tables: an index of another version is built anew.
const VERSION = 1
const CANDIDATES = 60
/**
 * Posts scored in one search, times the words searched for, as the time grows with both. Only very
 * common words need more: they are in hundreds of thousands of posts.
 */
const MOST_SCORED = 100_000
const RESULTS = 20
const PER_SITE = 2
const WORDS_SEARCHED = 6
/** Up to so many words, a plain search for every combination is at least as fast. */
const FEW_WORDS = 4
const SNIPPET_LENGTH = 300
const SNIPPET_LEAD = 100
// No wait is longer than 30 days, unless the clock was wrong. The extra day allows for small
// corrections of the clock.
const LONGEST_WAIT_MS = 31 * 24 * 60 * 60 * 1000
/** How long to wait while another Casement window writes to the same file. Searches never wait. */
const BUSY_WAIT_MS = 1000
const FEED_ROW = 'id, url, etag, last_modified AS lastModified, failures'

// feeds.id is never reused, so a late save cannot land on another feed.
// posts.position is the place in the feed: undated posts have nothing else to tell their age by.
// posts.text is packed: plain, the texts of all feeds on the list would not fit the size limit.
const SCHEMA = `
  CREATE TABLE feeds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url TEXT NOT NULL UNIQUE,
    etag TEXT,
    last_modified TEXT,
    failures INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER,
    shuffle INTEGER NOT NULL DEFAULT (random())
  );
  CREATE INDEX feeds_next ON feeds (next_at, shuffle);
  CREATE TABLE posts (
    id INTEGER PRIMARY KEY,
    feed_id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    text BLOB NOT NULL,
    date INTEGER
  );
  CREATE INDEX posts_feed ON posts (feed_id);
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE VIRTUAL TABLE words USING fts5(
    title, body, content='', contentless_delete=1, tokenize='porter unicode61'
  );
  PRAGMA user_version = ${VERSION};
`

type StoredPost = Post & { id: number; position: number }

class OtherVersion extends Error {}
class DamagedText extends Error {}

const pack = (text: string): Uint8Array => deflateRawSync(text)

/** The same rows with their texts readable. */
function unpacked<Row extends Post>(rows: unknown[]): Row[] {
  return (rows as (Omit<Row, 'text'> & { text: Uint8Array })[]).map((row) => {
    try {
      return { ...row, text: inflateRawSync(row.text).toString() } as Row
    } catch {
      throw new DamagedText()
    }
  })
}

/** Whether the file itself is broken, rather than busy or out of reach. */
export function isDamaged(error: unknown): boolean {
  if (error instanceof DamagedText) return true
  const code = (error as { errcode?: number } | null)?.errcode ?? 0
  // The low byte is the general kind: 11 is SQLITE_CORRUPT, 26 SQLITE_NOTADB.
  // A damaged index can also fail a constraint, with a bare 19. Mistakes in the data say which one.
  return [11, 26].includes(code & 0xff) || code === 19
}

/** Deletes the index, which must be closed: Windows does not delete an open file. */
export function deleteIndex(file: string): void {
  // The index itself goes last, so that it is still whole when another file is locked. Without its
  // -wal file it may not be, so -shm, which SQLite can make again, is tried first.
  for (const ending of ['-shm', '-wal', '']) rmSync(file + ending, { force: true })
}

function combinations(items: string[], size: number): string[][] {
  if (size === 0) return [[]]
  return items.flatMap((item, i) =>
    combinations(items.slice(i + 1), size - 1).map((rest) => [item, ...rest])
  )
}

/** An FTS5 search for at least so many of the terms. */
function atLeast(count: number, terms: string[]): string {
  if (count === 1) return `(${terms.join(' OR ')})`
  if (count === terms.length) return `(${terms.join(' AND ')})`
  const [first, ...rest] = terms
  return `((${first} AND ${atLeast(count - 1, rest)}) OR ${atLeast(count, rest)})`
}

/** In how many ways `size` things can be picked from `from`. */
function choose(from: number, size: number): number {
  if (size <= 0) return size === 0 ? 1 : 0
  return (choose(from - 1, size - 1) * from) / size
}

const quote = (word: string): string => `"${word.replaceAll('"', '""')}"`

interface Search {
  sql: string
  values: string[]
}

/**
 * The SQL that finds posts with enough of the words, each with a score, the lowest being the best,
 * and whether any of the words is in its title. Only posts with an id below `before` are looked at.
 * `count` is the number of words searched for, `enough` the FTS5 search for the same posts, and
 * `titles` finds those with enough of the words in the title. Null when there are no words to look for.
 */
export function wordSearch(
  words: string[],
  before = Number.MAX_SAFE_INTEGER
): (Search & { count: number; enough: string; titles: Search }) | null {
  const longest = words
    .filter((word) => !SPACELESS.test(word))
    .sort((a, b) => b.length - a.length)
    .slice(0, WORDS_SEARCHED)
  if (!longest.length) return null
  // mainWords took an "s" off "class" and "pies", and what is left has another stem.
  const terms = longest.map((word) =>
    /(?:s|ie)$/.test(word) ? `(${quote(word)} OR ${quote(`${word}s`)})` : quote(word)
  )
  // Rounded first: a product a hair above a whole number would ask for one word too many.
  const needed = Math.ceil(Number((TUNING.minMatch * terms.length).toFixed(6)))
  const inTitle = `{title} : ${atLeast(1, terms)}`
  const isIn = `IN (SELECT rowid FROM words WHERE words MATCH ? AND rowid < ${before})`
  // Word by word, as an FTS5 search for enough of six words takes several times as long.
  // Materialized, or SQLite can merge the two steps, and bm25 does not work in a grouped search.
  const each = 'SELECT rowid AS post, bm25(words) AS score FROM words WHERE words MATCH ?'
  const titles = {
    sql: `WITH each AS MATERIALIZED (${terms.map(() => each).join(' UNION ALL ')})
      SELECT post, sum(score) AS score, 1 AS titled FROM each
      GROUP BY post HAVING count(*) >= ${needed}`,
    values: terms.map((term) => `{title} : ${term}`)
  }
  if (terms.length <= FEW_WORDS) {
    const every = combinations(terms, needed).map((some) => `(${some.join(' AND ')})`)
    const enough = every.join(' OR ')
    return {
      sql: `SELECT rowid AS post, bm25(words, 4, 1) AS score, rowid ${isIn} AS titled
        FROM words WHERE words MATCH ? AND rowid < ${before}`,
      values: [inTitle, enough],
      count: terms.length,
      enough,
      titles
    }
  }
  // The same scores for more words. A post counts once for each combination it holds, but bm25 is
  // slow with that many phrases. So it gets each word once, and the result is multiplied by the
  // number of combinations with that word:
  // choose(words in the post - 1, needed - 1), here built up from 1 for each word past `needed`.
  const more = terms.slice(needed).map((_, i) => ({
    search: atLeast(needed + i + 1, terms),
    combinations: choose(needed + i - 1, needed - 2)
  }))
  const enough = atLeast(needed, terms)
  const times = ['1', ...more.map((step) => `${step.combinations} * (rowid ${isIn})`)].join(' + ')
  return {
    // The plus sign keeps SQLite from looking up the posts one by one, which takes minutes.
    sql: `SELECT rowid AS post, bm25(words, 4, 1) * (${times}) AS score, rowid ${isIn} AS titled
      FROM words WHERE words MATCH ? AND rowid < ${before} AND +rowid ${isIn}`,
    values: [...more.map((step) => step.search), inTitle, atLeast(1, terms), enough],
    count: terms.length,
    enough,
    titles
  }
}

/** The start of the text, or the part around the first of the words when that is further on. */
function excerpt(text: string, words: string[]): string {
  // By code points, so a cut never leaves half of an emoji behind.
  const points = Array.from(text)
  const letter = '[\\p{L}\\p{M}\\p{N}+#]'
  const patterns = words.map((word) => {
    const literal = word.replaceAll('+', '\\+')
    if (SPACELESS.test(word)) return literal
    // As in matchShare: the beginning of a word, or all of it for a single letter.
    return `(?<!${letter})${literal}${word.length === 1 ? `(?!${letter})` : ''}`
  })
  const match = new RegExp(patterns.join('|'), 'iu').exec(text)
  const at = match ? Array.from(text.slice(0, match.index)).length : 0
  if (at < SNIPPET_LENGTH - SNIPPET_LEAD) return points.slice(0, SNIPPET_LENGTH).join('')
  // The lead starts at a whole word.
  const lead = points.slice(at - SNIPPET_LEAD, at).join('').replace(/^\S*\s+/, '')
  return `…${lead}${points.slice(at, at + SNIPPET_LENGTH - SNIPPET_LEAD - 1).join('')}`
}

function toResult({ url, title, text, date }: Post, words: string[]): SourceResult {
  const facts = ['Personal site']
  if (date !== null) facts.push(`Published ${new Date(date).getUTCFullYear()}`)
  return {
    url,
    title,
    snippet: excerpt(text, words),
    fullText: text,
    kind: 'personal',
    date,
    facts,
    credit: { text: 'Small Web list', url: 'https://github.com/kagisearch/smallweb' },
    siteLimit: PER_SITE
  }
}

/** Posts of personal sites in one SQLite file. */
export class IndexStore {
  private readonly db: DatabaseSync

  /** Replaces a damaged file or one of another version. Any other trouble throws. */
  static open(file: string, mostScored = MOST_SCORED): IndexStore {
    try {
      return new IndexStore(file, mostScored)
    } catch (error) {
      if (!isDamaged(error) && !(error instanceof OtherVersion)) throw error
      deleteIndex(file)
      return new IndexStore(file, mostScored)
    }
  }

  private constructor(
    private readonly file: string,
    private readonly mostScored: number
  ) {
    this.db = new DatabaseSync(file, { timeout: BUSY_WAIT_MS })
    try {
      this.prepareFile()
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  private prepareFile(): void {
    const { user_version: version } = this.db.prepare('PRAGMA user_version').get()!
    const isNew = version === 0 && !this.db.prepare('SELECT 1 FROM sqlite_schema').get()
    if (!isNew && version !== VERSION) throw new OtherVersion()
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL')
    if (isNew) this.transaction(() => this.db.exec(SCHEMA))
  }

  private transaction(work: () => void): void {
    // Told at once that it will write: SQLite does not wait for a transaction that has read first.
    this.db.exec('BEGIN IMMEDIATE')
    try {
      work()
      this.db.exec('COMMIT')
    } catch (error) {
      // SQLite ends the transaction itself after some errors, such as a full disk.
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** Adds new feeds, and removes those not listed together with their posts. */
  setFeeds(urls: string[]): void {
    this.transaction(() => {
      const missing = new Set(urls)
      const add = this.db.prepare('INSERT INTO feeds (url) VALUES (?)')
      const dropWords = this.db.prepare(
        'DELETE FROM words WHERE rowid IN (SELECT id FROM posts WHERE feed_id = ?)'
      )
      const dropPosts = this.db.prepare('DELETE FROM posts WHERE feed_id = ?')
      const dropFeed = this.db.prepare('DELETE FROM feeds WHERE id = ?')
      for (const { id, url } of this.db.prepare('SELECT id, url FROM feeds').all()) {
        // Left to INSERT OR IGNORE, feeds already stored would each use up an id.
        if (missing.delete(url as string)) continue
        for (const drop of [dropWords, dropPosts, dropFeed]) drop.run(id)
      }
      for (const url of missing) add.run(url)
    })
  }

  /** A feed never visited, else the one due for longest, else null. */
  nextFeed(now: number): FeedRow | null {
    // Never visited is NULL, which sorts first.
    const row = this.db
      .prepare(
        `SELECT ${FEED_ROW} FROM feeds
         WHERE next_at IS NULL OR next_at <= ? OR next_at > ?
         ORDER BY next_at, shuffle LIMIT 1`
      )
      .get(now, now + LONGEST_WAIT_MS)
    return (row as unknown as FeedRow | undefined) ?? null
  }

  /** A random feed that has posts and no failures, or null. */
  healthyFeed(): FeedRow | null {
    // A random row, not a random id: the feed after a gap in the ids would be picked far more often.
    const { count } = this.db.prepare('SELECT count(*) AS count FROM feeds').get()!
    const start = this.db
      .prepare('SELECT id FROM feeds ORDER BY id LIMIT 1 OFFSET ?')
      .get(Math.floor(Math.random() * Number(count)))
    if (!start) return null
    const next = this.db.prepare(
      `SELECT ${FEED_ROW} FROM feeds
       WHERE id >= ? AND failures = 0 AND EXISTS (SELECT 1 FROM posts WHERE feed_id = feeds.id)
       ORDER BY id LIMIT 1`
    )
    return ((next.get(start.id) ?? next.get(0)) as unknown as FeedRow | undefined) ?? null
  }

  /** Records a visit and adds its posts to the stored ones; null when it brought none to read. */
  save(feedId: number, posts: Post[] | null, visit: FeedVisit): void {
    this.transaction(() => {
      const { changes } = this.db
        .prepare('UPDATE feeds SET failures = ?, next_at = ? WHERE id = ?')
        .run(visit.failures, visit.nextAt, feedId)
      // The feed can leave the list while it is being fetched.
      if (!changes) return
      if (visit.etag !== undefined) {
        this.db.prepare('UPDATE feeds SET etag = ? WHERE id = ?').run(visit.etag, feedId)
      }
      if (visit.lastModified !== undefined) {
        this.db
          .prepare('UPDATE feeds SET last_modified = ? WHERE id = ?')
          .run(visit.lastModified, feedId)
      }
      if (posts) this.savePosts(feedId, posts)
    })
  }

  private savePosts(feedId: number, posts: Post[]): void {
    const insert = this.db.prepare(
      'INSERT INTO posts (feed_id, position, url, title, text, date) VALUES (?, ?, ?, ?, ?, ?)'
    )
    const update = this.db.prepare(
      'UPDATE posts SET position = ?, title = ?, text = ?, date = ? WHERE id = ?'
    )
    const remove = this.db.prepare('DELETE FROM posts WHERE id = ?')
    const addWords = this.db.prepare('INSERT INTO words (rowid, title, body) VALUES (?, ?, ?)')
    const removeWords = this.db.prepare('DELETE FROM words WHERE rowid = ?')

    const stored = unpacked<StoredPost>(
      this.db
        .prepare(
          'SELECT id, position, url, title, text, date FROM posts WHERE feed_id = ? ORDER BY position'
        )
        .all(feedId)
    )
    const leftOver = new Map(stored.map((post) => [post.url, post]))
    const inFeed = new Set(posts.map((post) => post.url))
    const kept = choosePosts([...posts, ...stored.filter((post) => !inFeed.has(post.url))])

    kept.forEach(({ url, title, text, date }, position) => {
      const old = leftOver.get(url)
      leftOver.delete(url)
      if (!old) {
        const { lastInsertRowid } = insert.run(feedId, position, url, title, pack(text), date)
        addWords.run(lastInsertRowid, title, text)
        return
      }
      const sameWords = old.title === title && old.text === text
      if (sameWords && old.date === date && old.position === position) return
      update.run(position, title, pack(text), date, old.id)
      if (sameWords) return
      removeWords.run(old.id)
      addWords.run(old.id, title, text)
    })
    for (const { id } of leftOver.values()) {
      remove.run(id)
      removeWords.run(id)
    }
  }

  /** The posts a word search scores best, best first. */
  private best({ sql, values }: Search): Post[] {
    // Titles get places of their own, or texts that repeat a word would take them all.
    // The posts are read last: they are half of the file.
    const rows = this.db
      .prepare(
        `WITH found AS MATERIALIZED (${sql})
         SELECT url, title, text, date FROM (
           SELECT * FROM (SELECT * FROM found ORDER BY score LIMIT ${CANDIDATES})
           UNION
           SELECT * FROM (SELECT * FROM found WHERE titled ORDER BY score LIMIT ${CANDIDATES})
         ) JOIN posts ON posts.id = post ORDER BY score`
      )
      .all(...values)
    return unpacked<Post>(rows)
  }

  /** The best 20 posts, at most two from one site, those with the words in the title first. */
  search(query: string): SourceResult[] {
    const words = mainWords(query)
    const found = wordSearch(words)
    if (!found) return []
    // When too many posts match, the first ones have to do, in the order they were stored, and those
    // with enough of the words in the title, which are the best matches there are.
    const tooMany = this.db
      .prepare('SELECT rowid AS post FROM words WHERE words MATCH ? ORDER BY rowid LIMIT 1 OFFSET ?')
      .get(found.enough, Math.floor(this.mostScored / found.count))
    const candidates = tooMany
      ? [found.titles, wordSearch(words, Number(tooMany.post))!].flatMap((some) => this.best(some))
      : this.best(found)

    // The sort is stable, so equal matches stay in SQLite's order.
    const ranked = candidates
      .map((post) => toResult(post, words))
      .filter((result) => passes(words, result))
      .map((result) => ({ result, match: matchOf(words, result) }))
      .sort((a, b) => b.match - a.match)

    const results: SourceResult[] = []
    const seen = new Set<string>()
    const perSite = new Map<string, number>()
    for (const { result } of ranked) {
      const page = pageKey(result.url)
      const site = hostOf(result.url)
      const taken = perSite.get(site) ?? 0
      // Two feeds of one site can hold the same post.
      if (page === null || taken === PER_SITE || seen.has(page)) continue
      seen.add(page)
      perSite.set(site, taken + 1)
      if (results.push(result) === RESULTS) break
    }
    return results
  }

  /** visited: feeds tried at least once. bytes: the size on disk. */
  counts(): { feeds: number; visited: number; posts: number; bytes: number } {
    const row = this.db
      .prepare(
        `SELECT count(*) AS feeds, count(next_at) AS visited,
           (SELECT count(*) FROM posts) AS posts FROM feeds`
      )
      .get() as { feeds: number; visited: number; posts: number }
    const size = (path: string): number => statSync(path, { throwIfNoEntry: false })?.size ?? 0
    return { ...row, bytes: size(this.file) + size(`${this.file}-wal`) }
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key)
    return (row?.value as string | undefined) ?? null
  }

  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, value)
  }

  close(): void {
    this.db.close()
  }
}
