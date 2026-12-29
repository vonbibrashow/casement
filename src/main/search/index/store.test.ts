import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SourceResult } from '../types'
import type { Post } from './feed'
import { rank } from '../rank'
import { deleteIndex, IndexStore, isDamaged, wordSearch } from './store'

const FEED = 'https://a.example/feed'
const DAY = 24 * 60 * 60 * 1000
const VISIT = { failures: 0, nextAt: 1000 }

let folder: string
let file: string
let store: IndexStore

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'casement-index-'))
  file = join(folder, 'index.db')
  store = IndexStore.open(file)
})

afterEach(() => {
  store.close()
  rmSync(folder, { recursive: true })
})

function reopen(): void {
  store.close()
  store = IndexStore.open(file)
}

const post = (path: string, title: string, text = '', date: number | null = null): Post => ({
  url: `https://a.example/${path}`,
  title,
  text,
  date
})

/** Saves the posts under a feed of their own, and gives its id. */
function add(posts: Post[], feed = FEED): number {
  store.setFeeds([...feedUrls(), feed])
  const id = feedId(feed)
  store.save(id, posts, VISIT)
  return id
}

// Read past the store, which has no reason to list its feeds.
function read(sql: string): Record<string, unknown>[] {
  const db = new DatabaseSync(file)
  try {
    return db.prepare(sql).all()
  } finally {
    db.close()
  }
}
const feedUrls = (): string[] => read('SELECT url FROM feeds').map((row) => row.url as string)
const feedId = (url: string): number =>
  read('SELECT id, url FROM feeds').find((row) => row.url === url)!.id as number

const paths = (results: SourceResult[]): string[] => results.map((r) => new URL(r.url).pathname.slice(1))
const find = (query: string): string[] => paths(store.search(query))

describe('saving', () => {
  it('keeps posts after closing', () => {
    add([post('1', 'Rust notes', 'On lifetimes', Date.UTC(2016, 5, 1))])
    reopen()
    expect(find('rust')).toEqual(['1'])
    expect(store.counts()).toMatchObject({ feeds: 1, visited: 1, posts: 1 })
  })

  it('adds, updates and keeps posts on a second visit', () => {
    const id = add([post('gone', 'Walnut table'), post('changed', 'Zebra crossing', 'Old quagga')])
    store.save(id, [post('changed', 'Giraffe crossing', 'New okapi'), post('new', 'Birch chair')], VISIT)
    expect(find('walnut')).toEqual(['gone'])
    expect(find('birch')).toEqual(['new'])
    expect(find('giraffe')).toEqual(['changed'])
    expect(find('crossing okapi')).toEqual(['changed'])
    expect(store.counts().posts).toBe(3)
    // Asked of the words table itself: search would hide a leftover word by judging the new text.
    expect(read(`SELECT rowid FROM words WHERE words MATCH 'zebra OR quagga'`)).toEqual([])
  })

  it('updates a post of which only the date changed', () => {
    const id = add([post('1', 'Rust', '', Date.UTC(2016, 0, 5))])
    store.save(id, [post('1', 'Rust', '', Date.UTC(2017, 0, 5))], VISIT)
    expect(store.search('rust')[0].date).toBe(Date.UTC(2017, 0, 5))
  })

  it('keeps the 10 newest and 10 oldest posts of all visits', () => {
    const dated = (n: number): Post => post(`${n}`, `Rust day${n}x`, '', n * DAY)
    const days = (from: number, to: number): Post[] =>
      Array.from({ length: to - from + 1 }, (_, i) => dated(to - i))
    const id = add(days(1, 20))
    store.save(id, days(18, 25), VISIT)
    expect(store.counts().posts).toBe(20)
    expect(find('day10x')).toEqual(['10'])
    expect(find('day11x')).toEqual([])
    expect(find('day16x')).toEqual(['16'])
    expect(read(`SELECT rowid FROM words WHERE words MATCH 'day11x'`)).toEqual([])
  })

  it('keeps undated posts in feed order, newest first, over many visits', () => {
    const undated = (n: number): Post => post(`${n}`, `Rust day${n}x`)
    const id = add(Array.from({ length: 15 }, (_, i) => undated(15 - i)))
    // The feed holds only its latest post from here on.
    for (let n = 16; n <= 40; n++) store.save(id, [undated(n)], VISIT)
    const kept = read('SELECT url FROM posts').map((row) => Number(new URL(row.url as string).pathname.slice(1)))
    const oldest = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    expect(kept.sort((a, b) => a - b)).toEqual([...oldest, ...oldest.map((n) => n + 30)])
  })

  it('keeps the posts when given none, and only then', () => {
    const id = add([post('1', 'Rust')])
    store.save(id, null, { failures: 1, nextAt: 5000 })
    expect(find('rust')).toEqual(['1'])
    expect(store.nextFeed(5000)).toMatchObject({ failures: 1 })
  })

  it('keeps texts packed, and gives them back as they were', () => {
    const texts = ['', 'Rust', 'Größe 😀 酵母 '.repeat(100)]
    add(texts.map((text, i) => ({ ...post('', 'Rust', text), url: `https://${i}.example/` })))
    expect(store.search('rust').map((result) => result.fullText).sort()).toEqual([...texts].sort())
    const [{ bytes }] = read('SELECT max(length(CAST(text AS BLOB))) AS bytes FROM posts')
    expect(bytes).toBeLessThan(100)
  })

  it('writes only the posts that changed', () => {
    const same = [post('1', 'Rust', 'Größe 😀 '.repeat(100)), post('2', 'Rust')]
    const id = add([...same, post('3', 'Rust', 'Old')])
    read(`CREATE TRIGGER noted AFTER UPDATE ON posts
      BEGIN INSERT INTO meta VALUES (new.url, 'written'); END`)
    store.save(id, [...same, post('3', 'Rust', 'New')], VISIT)
    expect(read('SELECT key FROM meta').map((row) => row.key)).toEqual(['https://a.example/3'])
  })

  it('changes nothing when it fails halfway', () => {
    const id = add([post('1', 'Rust')])
    const unstorable = { ...post('2', 'Cobol'), date: {} as number }
    const visit = { failures: 7, nextAt: 9000 }
    expect(() => store.save(id, [post('1', 'Haskell'), unstorable], visit)).toThrow()
    expect(find('rust')).toEqual(['1'])
    expect(find('haskell')).toEqual([])
    expect(store.nextFeed(1000)).toMatchObject({ id, failures: 0 })
    store.save(id, [post('1', 'Haskell')], VISIT)
    expect(find('haskell')).toEqual(['1'])
  })

  it('keeps one address from two feeds apart', () => {
    add([post('1', 'Rust')])
    add([post('1', 'Rust')], 'https://b.example/feed')
    expect(store.counts().posts).toBe(2)
    expect(find('rust')).toEqual(['1'])
    store.setFeeds(['https://b.example/feed'])
    expect(store.counts().posts).toBe(1)
    expect(find('rust')).toEqual(['1'])
  })
})

describe('feeds', () => {
  it('keeps what is known about feeds that stay, and drops removed ones with their posts', () => {
    const id = add([post('1', 'Rust')])
    add([post('2', 'Rust')], 'https://b.example/feed')
    store.save(id, null, { etag: 'e', lastModified: 'm', failures: 2, nextAt: 50 })
    store.setFeeds([FEED, FEED, 'https://c.example/feed'])
    expect(find('rust')).toEqual(['1'])
    expect(read(`SELECT rowid FROM words WHERE words MATCH 'rust'`)).toHaveLength(1)
    expect(store.counts()).toMatchObject({ feeds: 2, visited: 1, posts: 1 })
    store.setFeeds([FEED])
    const known = { id, url: FEED, etag: 'e', lastModified: 'm', failures: 2 }
    expect({ ...store.nextFeed(50) }).toEqual(known)
  })

  it('leaves out what was fetched for a feed removed in the meantime', () => {
    const id = add([])
    store.setFeeds([])
    store.setFeeds(['https://b.example/feed'])
    store.save(id, [post('1', 'Rust')], VISIT)
    expect(store.counts()).toMatchObject({ visited: 0, posts: 0 })
  })

  it('remembers validators that a visit does not mention, and clears those that are null', () => {
    const id = add([])
    store.save(id, null, { ...VISIT, etag: 'e', lastModified: 'm' })
    store.save(id, null, VISIT)
    expect(store.nextFeed(1000)).toMatchObject({ etag: 'e', lastModified: 'm' })
    store.save(id, [], { ...VISIT, etag: null, lastModified: null })
    expect(store.nextFeed(1000)).toMatchObject({ etag: null, lastModified: null })
  })

  it('gives unvisited feeds first, shuffled the same way each time, then the longest due', () => {
    const urls = Array.from({ length: 30 }, (_, i) => `https://${i}.example/feed`)
    store.setFeeds(urls)
    const order: string[] = []
    for (let i = 0; i < urls.length; i++) {
      const feed = store.nextFeed(0)!
      expect(store.nextFeed(0)).toEqual(feed)
      if (i === 15) {
        reopen()
        expect(store.nextFeed(0)).toEqual(feed)
      }
      order.push(feed.url)
      store.save(feed.id, null, { failures: 0, nextAt: 1000 - i })
    }
    expect([...order].sort()).toEqual([...urls].sort())
    expect(order).not.toEqual(urls)

    expect(store.nextFeed(970)).toBeNull()
    expect(store.nextFeed(971)?.url).toBe(order[29])
    expect(store.nextFeed(2000)?.url).toBe(order[29])
    store.setFeeds([...urls, 'https://new.example/feed'])
    expect(store.nextFeed(2000)?.url).toBe('https://new.example/feed')
  })

  it('takes a feed due impossibly late for one that is due', () => {
    // Saved while the clock was wrong. The longest wait there is, is 30 days.
    const id = add([])
    store.save(id, null, { failures: 0, nextAt: 30 * DAY })
    expect(store.nextFeed(0)).toBeNull()
    store.save(id, null, { failures: 0, nextAt: 32 * DAY })
    expect(store.nextFeed(0)).toMatchObject({ id })
  })

  it('uses up no ids for feeds already listed', () => {
    const urls = Array.from({ length: 50 }, (_, i) => `https://${i}.example/feed`)
    store.setFeeds(urls)
    store.setFeeds(urls)
    store.setFeeds(urls.slice(1))
    store.setFeeds([...urls.slice(1), 'https://new.example/feed'])
    expect(feedId('https://new.example/feed')).toBe(51)
  })

  describe('healthyFeed', () => {
    const url = (i: number): string => `https://${i}.example/feed`

    it('finds none in an empty store, and none without posts or with failures', () => {
      expect(store.healthyFeed()).toBeNull()
      store.setFeeds([url(0)])
      expect(store.healthyFeed()).toBeNull()
      add([], url(1))
      const failing = add([post('1', 'Rust')], url(2))
      store.save(failing, null, { failures: 1, nextAt: 1000 })
      expect(store.healthyFeed()).toBeNull()
    })

    it('finds the only one wherever it starts, also past removed feeds', () => {
      store.setFeeds(Array.from({ length: 50 }, (_, i) => url(i)))
      const id = feedId(url(20))
      store.save(id, [post('1', 'Rust')], { ...VISIT, etag: 'e', lastModified: 'm' })
      store.setFeeds([url(0), url(20), url(49)])
      const random = vi.spyOn(Math, 'random')
      for (const start of [0, 0.3, 0.5, 0.999999]) {
        random.mockReturnValue(start)
        const healthy = { id, url: url(20), etag: 'e', lastModified: 'm', failures: 0 }
        expect({ ...store.healthyFeed() }).toEqual(healthy)
      }
      random.mockRestore()
    })

    it('picks all about equally often after the list has changed', () => {
      const old = Array.from({ length: 200 }, (_, i) => url(i))
      store.setFeeds(old)
      // Every tenth is gone, and there is a new one after every twentieth.
      const changed = old.flatMap((address, i) => [
        ...(i % 10 === 5 ? [] : [address]),
        ...(i % 20 === 0 ? [url(1000 + i)] : [])
      ])
      store.setFeeds(changed)
      for (const { id } of read('SELECT id FROM feeds')) {
        store.save(id as number, [post(`${id}`, 'Rust')], VISIT)
      }

      const picks = new Map<string, number>()
      const random = vi.spyOn(Math, 'random')
      for (let i = 0; i < 10 * changed.length; i++) {
        random.mockReturnValue(i / (10 * changed.length))
        const found = store.healthyFeed()!.url
        picks.set(found, (picks.get(found) ?? 0) + 1)
      }
      random.mockRestore()
      expect([...picks.keys()].sort()).toEqual([...changed].sort())
      // Ten each, give or take one for rounding.
      expect(Math.min(...picks.values())).toBeGreaterThanOrEqual(9)
      expect(Math.max(...picks.values())).toBeLessThanOrEqual(11)
    })

    it('gives every one a chance, the first and the last too', () => {
      for (let i = 0; i < 4; i++) add([post(`${i}`, 'Rust')], url(i))
      const found = new Set(Array.from({ length: 200 }, () => store.healthyFeed()!.url))
      expect(found.size).toBe(4)
    })
  })
})

describe('search', () => {
  it('finds other forms of a word', () => {
    add([post('1', 'Rusting gates')])
    expect(find('rust')).toEqual(['1'])
  })

  // Main words lose one final "s", which leaves "clas" and "pie".
  it.each(['class', 'business', 'pies', 'gas', 'kubernetes'])('finds "%s" by the same word', (word) => {
    add([post('1', word)])
    expect(find(word)).toEqual(['1'])
  })

  it('needs two of three words, but both of two', () => {
    add([post('1', 'Walnut table')])
    expect(find('walnut table varnish')).toEqual(['1'])
    expect(find('walnut varnish birch')).toEqual([])
    expect(find('walnut varnish')).toEqual([])
  })

  it('needs three of five words', () => {
    add([post('3', 'Walnut table varnish'), post('2', 'Walnut table')])
    expect(find('walnut table varnish birch chair')).toEqual(['3'])
  })

  it('looks for the six longest words, and judges by all', () => {
    const query = 'ox yak emu elephants crocodile butterfly alligator porcupine armadillo'
    const longest = 'Elephants crocodile butterfly alligator'
    add([post('4', longest), post('6', `${longest} ox yak`), post('short', 'Ox yak emu elephants crocodile butterfly')])
    // "4" has enough of the six longest but not of all nine; "short" the other way round.
    expect(find(query)).toEqual(['6'])
  })

  it('puts a title match before a text match', () => {
    const filler = 'plain words '.repeat(5)
    add([
      post('text', 'Walnut', `table ${filler}`),
      post('title', 'Walnut table', filler)
    ])
    expect(find('walnut table')).toEqual(['title', 'text'])
  })

  it('puts more mentions in the title first among equal matches', () => {
    add([
      post('text', 'Rust tale one', 'rust rust'),
      post('title', 'Rust rust tale', 'some words')
    ])
    expect(find('rust')).toEqual(['title', 'text'])
  })

  it('needs one of the words in the title, as the ranking does', () => {
    add([
      post('none', 'My week', 'I tried rust on a server'),
      post('one', 'My server', 'I tried rust'),
      post('few', 'My server', 'I tried bread')
    ])
    expect(find('rust')).toEqual([])
    expect(find('rust server')).toEqual(['one'])
    const ranked = rank('rust server', [store.search('rust server')], { boosted: [], blocked: [] }, new Set())
    expect(paths(ranked)).toEqual(['one'])
  })

  it('does not let texts that repeat a word crowd out titles', () => {
    const many = (feed: string, title: string, text: string, count: number): void => {
      const posts = Array.from({ length: count }, (_, n) => ({ ...post('', title, text), url: `https://${feed}${n}.example/${feed}` }))
      add(posts, `https://${feed}.example/feed`)
    }
    for (const feed of ['text1', 'text2', 'text3']) many(feed, 'My week', 'rust '.repeat(50), 20)
    many('text4', 'My week', 'rust '.repeat(50), 10)
    many('titled', 'Learning Rust the slow way', 'plain words '.repeat(100), 10)
    expect(find('rust')).toEqual(Array(10).fill('titled'))
  })

  describe('with a word in the title of too many posts to score', () => {
    const on = (n: number, title: string, text = ''): Post => ({ ...post('', title, text), url: `https://${n}.example/${n}` })

    beforeEach(() => {
      store.close()
      store = IndexStore.open(file, 5)
    })

    it('still finds those with enough of the words, the most in the title first', () => {
      add([1, 2, 3, 4].map((n) => on(n, 'Time', n === 4 ? 'one' : 'none')))
      const most = [on(5, 'One time'), on(6, 'One more time'), on(7, 'Week', 'one more time')]
      add(most, 'https://b.example/feed')
      expect(find('one more time')).toEqual(['6', '5', '4'])
    })

    it('leaves them unscored', () => {
      const posts = [on(1, 'Time for a long title'), on(2, 'Time'), on(3, 'Time'), on(4, 'Time'), on(5, 'Time')]
      add(posts)
      expect(find('time').at(-1)).toBe('1')
      add([on(6, 'Time')], 'https://b.example/feed')
      expect(find('time')).toEqual(['1', '2', '3', '4', '5', '6'])
    })

    /** 600 of them, from 30 sites. */
    function addMany(): void {
      const urls = Array.from({ length: 30 }, (_, i) => `https://${i}.example/feed`)
      store.setFeeds(urls)
      urls.forEach((url, i) => {
        const posts = Array.from({ length: 20 }, (_, n) => on(100 * i + n, 'Time', 'one'))
        store.save(feedId(url), posts, VISIT)
      })
    }

    it('misses none with more of the words in the title', () => {
      addMany()
      const id = feedId('https://29.example/feed')
      store.save(id, [on(9999, 'One time')], VISIT)
      expect(find('one time')[0]).toBe('9999')
    })

    it('takes them from all over the index', () => {
      addMany()
      // As stored: the first half of the sites, then the other half.
      const early = find('time').filter((path) => Number(path) < 1500).length
      expect(early).toBeGreaterThanOrEqual(5)
      expect(early).toBeLessThanOrEqual(15)
    })
  })

  it('shows one page once, however its address is written', () => {
    const at = (url: string): Post => ({ ...post('', 'Rust'), url })
    add([at('https://a.example/x?utm_source=rss'), at('https://b.example/y')])
    add([at('https://a.example/x?utm_source=atom'), at('http://www.b.example/y/')], 'https://b.example/feed')
    expect(store.search('rust')).toHaveLength(2)
    add([at('https://a.example/x'), at('https://a.example/other')], 'https://c.example/feed')
    expect(find('rust').sort()).toEqual(expect.arrayContaining(['other', 'x']))
    expect(store.search('rust')).toHaveLength(3)
  })

  it('treats the search as plain words', () => {
    add([post('1', 'C++ and rust near "quoted" things')])
    for (const query of ['"', '*', 'NEAR', 'AND', 'NOT', '"rust', 'rust*', 'NEAR(rust quoted)', 'title:rust', '-rust', '^rust', '(', '\0', "'"]) {
      expect(() => store.search(query), query).not.toThrow()
    }
    expect(find('c++')).toEqual(['1'])
    expect(find('"rust" near*')).toEqual(['1'])
    // These hold nothing the index keeps, and must not match every post.
    for (const query of ['#', '++', '# ++', '😀']) expect(find(query), query).toEqual([])
  })

  it('leaves the judging of signs to the ranking', () => {
    add([post('1', '1 + 1 is 2'), post('2', '1 is 1')])
    expect(find('1 + 1')).toEqual(['1'])
  })

  it('finds nothing for no words or only words written without spaces', () => {
    add([post('1', '酵母 notes', '酵母')])
    for (const query of ['', '  ', '?!', '酵母', '酵母パン']) expect(find(query), query).toEqual([])
    expect(find('酵母 notes')).toEqual(['1'])
  })

  it('shows the matching part of a long text', () => {
    const text = `${'Плохо 😀 filler '.repeat(70)}then varnish it ${'and more '.repeat(40)}`
    add([post('1', 'Walnut table', text)])
    const [{ snippet, fullText }] = store.search('walnut varnish')
    expect(snippet).toContain('then varnish it and more')
    expect(snippet).toMatch(/^…(Плохо|😀|filler) /)
    expect(Array.from(snippet).length).toBeLessThanOrEqual(300)
    expect(Array.from(snippet).length).toBeGreaterThan(250)
    expect(fullText).toBe(text)
  })

  it('shows the start of a text that matches early or only in the title', () => {
    const text = `Unvarnished ${'😀 word '.repeat(100)}`
    add([post('1', 'Walnut varnish', text)])
    const start = Array.from(text).slice(0, 300).join('')
    // "Unvarnished" does not begin with the word, so it is no match.
    expect(store.search('varnish')[0].snippet).toBe(start)
    expect(store.search('unvarnished walnut')[0].snippet).toBe(start)
  })

  it('describes a result', () => {
    add([post('1', 'Rust <b>', 'Notes', Date.UTC(2016, 11, 31, 23)), post('2', 'Rust')])
    const [dated, undated] = store.search('rust').sort((a, b) => a.url.localeCompare(b.url))
    expect(dated).toEqual({
      url: 'https://a.example/1',
      title: 'Rust <b>',
      snippet: 'Notes',
      fullText: 'Notes',
      kind: 'personal',
      date: Date.UTC(2016, 11, 31, 23),
      facts: ['Personal site', 'Published 2016'],
      credit: { text: 'Small Web list', url: 'https://github.com/kagisearch/smallweb' },
      siteLimit: 2
    })
    expect(undated).toMatchObject({ date: null, facts: ['Personal site'] })
  })

  it('gives at most 20 results, two from each site', () => {
    const on = (host: string, n: number): Post => ({ ...post('', 'Rust'), url: `https://${host}/${n}` })
    // One site's posts match best: the others are longer.
    add(Array.from({ length: 20 }, (_, n) => on(n % 2 ? 'www.big.example' : 'big.example', n)))
    expect(store.search('rust')).toHaveLength(2)
    for (const feed of ['b', 'c']) {
      const others = Array.from({ length: 15 }, (_, n) => on(`${feed}${n}.example`, n))
      add(others.map((p) => ({ ...p, title: 'Rust on a small site' })), `https://${feed}.example/feed`)
    }
    const results = store.search('rust')
    expect(results).toHaveLength(20)
    expect(results.filter((r) => r.url.includes('big.example'))).toHaveLength(2)
  })
})

describe('the word search', () => {
  // "class" and "pie" are searched in two forms each.
  const WORDS = ['class', 'pie', 'garden', 'walnut', 'copper', 'lantern']

  let words: DatabaseSync

  beforeEach(() => {
    words = new DatabaseSync(':memory:')
    words.exec(`CREATE VIRTUAL TABLE words USING fts5(
      title, body, content='', contentless_delete=1, tokenize='porter unicode61'
    )`)
    let seed = 1
    const random = (below: number): number => {
      seed = (seed * 48_271) % 2_147_483_647
      return seed % below
    }
    // Each word is rarer than the one before it: the first is in most posts, the last in few.
    const pool = WORDS.flatMap((word, i) => Array<string>(12 - 2 * i).fill(word))
    const text = (length: number): string =>
      Array.from({ length }, () => pool[random(50)] ?? 'filler').join(' ')
    const add = words.prepare('INSERT INTO words (title, body) VALUES (?, ?)')
    for (let i = 0; i < 1500; i++) add.run(text(1 + random(4)), text(2 + random(20)))
  })

  afterEach(() => words.close())

  function combinations(items: string[], size: number): string[][] {
    if (size === 0) return [[]]
    return items.flatMap((item, i) =>
      combinations(items.slice(i + 1), size - 1).map((rest) => [item, ...rest])
    )
  }

  /** Best first. Scores are rounded, as adding the same numbers in another order can change the last digit. */
  function ordered(sql: string, values: string[]): string[] {
    return words
      .prepare(sql)
      .all(...values)
      .map(({ post, score }) => ({ post: Number(post), score: Number(score).toPrecision(9) }))
      .sort((a, b) => Number(a.score) - Number(b.score) || a.post - b.post)
      .map(({ post, score }) => `${post}: ${score}`)
  }

  it.each([
    [1, 1],
    [2, 2],
    [3, 2],
    [4, 3],
    [5, 3],
    [6, 4]
  ])('of %i words gives the posts and order of every combination of %i, with one of them in the title', (count, needed) => {
    const searched = WORDS.slice(0, count)
    const terms = searched.map((word) =>
      word === 'class' || word === 'pie' ? `("${word}" OR "${word}s")` : `"${word}"`
    )
    const every = combinations(terms, needed).map((some) => `(${some.join(' AND ')})`)
    const expected = (inTitle: string): string[] =>
      ordered(
        `SELECT rowid AS post, bm25(words, 4, 1) AS score FROM words WHERE words MATCH ?
          AND +rowid IN (SELECT rowid FROM words WHERE words MATCH ?)`,
        [every.join(' OR '), `{title} : (${inTitle})`]
      )

    const { sql, values } = wordSearch(searched)!
    const all = expected(terms.join(' OR '))
    expect(all.length).toBeGreaterThan(100)
    expect(all.length).toBeLessThan(1500)
    expect(ordered(sql, values)).toEqual(all)
  })
})

describe('the file', () => {
  it('keeps notes', () => {
    expect(store.getMeta('list')).toBeNull()
    store.setMeta('list', 'one')
    store.setMeta('list', 'two')
    reopen()
    expect(store.getMeta('list')).toBe('two')
  })

  it('counts its size with the part not yet merged', () => {
    add([post('1', 'Rust')])
    const wal = statSync(`${file}-wal`).size
    expect(wal).toBeGreaterThan(0)
    expect(store.counts().bytes).toBe(statSync(file).size + wal)
  })

  const damage: [string, () => void][] = [
    ['random bytes', () => writeFileSync(file, Buffer.from(Array.from({ length: 9000 }, (_, i) => (i * 7919) % 251)))],
    ['a file cut short', () => truncateSync(file, 4096)],
    ['another version', () => setVersion(99)],
    ['a database of something else', () => setVersion(0)]
  ]
  function setVersion(version: number): void {
    const db = new DatabaseSync(file)
    db.exec(`PRAGMA user_version = ${version}`)
    db.close()
  }

  it.each(damage)('starts again after %s', (_name, spoil) => {
    add([post('1', 'Rust')])
    store.close()
    spoil()
    writeFileSync(`${file}-wal`, 'left over')
    writeFileSync(`${file}-shm`, 'left over')
    store = IndexStore.open(file)
    expect(store.counts()).toMatchObject({ feeds: 0, posts: 0 })
    add([post('2', 'Rust')])
    reopen()
    expect(find('rust')).toEqual(['2'])
  })

  it('is deleted with the files beside it', () => {
    store.close()
    const files = [file, `${file}-wal`, `${file}-shm`]
    for (const path of files) writeFileSync(path, 'left over')
    deleteIndex(file)
    expect(files.filter((path) => existsSync(path))).toEqual([])
    deleteIndex(file)
    store = IndexStore.open(file)
  })

  it.each(['-wal', '-shm'])('deletes no index when its %s file cannot be deleted', (ending) => {
    add([post('1', 'Rust')])
    store.close()
    // Like a locked file, a folder stays.
    mkdirSync(file + ending)
    expect(() => deleteIndex(file)).toThrow()
    rmSync(file + ending, { recursive: true })
    store = IndexStore.open(file)
    expect(find('rust')).toEqual(['1'])
  })

  it('leaves a locked file alone', () => {
    add([post('1', 'Rust')])
    store.close()
    const other = new DatabaseSync(file)
    other.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE')
    try {
      expect(() => IndexStore.open(file)).toThrow(/locked/)
    } finally {
      other.close()
    }
    store = IndexStore.open(file)
    expect(find('rust')).toEqual(['1'])
  })

  describe('that another Casement window is writing to', () => {
    // In a thread of its own, as the store holds this one up while it waits.
    const OTHER = `
      const { parentPort, workerData } = require('node:worker_threads')
      const { DatabaseSync } = require('node:sqlite')
      const db = new DatabaseSync(workerData.file)
      db.exec("BEGIN IMMEDIATE; INSERT INTO meta VALUES ('theirs', 'kept')")
      parentPort.postMessage('writing')
      setTimeout(() => { db.exec('COMMIT'); db.close() }, workerData.ms)
    `
    let ended: Promise<unknown>
    async function writeElsewhere(ms: number): Promise<void> {
      const worker = new Worker(OTHER, { eval: true, workerData: { file, ms } })
      ended = once(worker, 'exit')
      await once(worker, 'message')
    }

    it.each<[string, () => void]>([
      ['a note', () => store.setMeta('ours', 'kept')],
      ['the site list', () => store.setFeeds([FEED, 'https://b.example/feed'])],
      ['a visit', () => store.save(feedId(FEED), [post('2', 'Rust')], VISIT)]
    ])('waits to save %s', async (_, save) => {
      add([post('1', 'Rust')])
      await writeElsewhere(200)
      save()
      await ended
      expect(store.getMeta('theirs')).toBe('kept')
    })

    it('still answers searches at once, and gives up a write after about a second', async () => {
      add([post('1', 'Rust')])
      await writeElsewhere(2000)
      const start = performance.now()
      expect(find('rust')).toEqual(['1'])
      expect(performance.now() - start).toBeLessThan(500)
      expect(() => store.setMeta('ours', 'lost')).toThrow(/locked/)
      expect(performance.now() - start).toBeGreaterThan(900)
      await ended
    })

    it('closes at once', async () => {
      add([post('1', 'Rust')])
      await writeElsewhere(1500)
      const start = performance.now()
      store.close()
      expect(performance.now() - start).toBeLessThan(500)
      await ended
      store = IndexStore.open(file)
    })
  })

  it('leaves alone what it cannot open', () => {
    const taken = join(folder, 'taken')
    mkdirSync(taken)
    expect(() => IndexStore.open(taken)).toThrow()
    expect(existsSync(taken)).toBe(true)
  })

  it.each(["x'ffff'", "x''", "'Notes'", '7'])('recognises %s as a damaged text', (value) => {
    const id = add([post('1', 'Rust', 'Notes')])
    read(`UPDATE posts SET text = ${value}`)
    for (const use of [() => store.search('rust'), () => store.save(id, [post('2', 'Rust')], VISIT)]) {
      let error: unknown
      try {
        use()
      } catch (caught) {
        error = caught
      }
      expect(isDamaged(error)).toBe(true)
    }
    expect(store.counts().posts).toBe(1)
  })

  it('recognises damage found while running', () => {
    add(Array.from({ length: 20 }, (_, i) => post(`${i}`, 'Rust', 'word '.repeat(300))))
    store.close()
    const bytes = readFileSync(file)
    // The first page says what the file is, so it still opens.
    writeFileSync(file, bytes.fill(0xff, 4096))
    store = IndexStore.open(file)
    let error: unknown
    try {
      store.search('rust')
    } catch (caught) {
      error = caught
    }
    expect(isDamaged(error)).toBe(true)
    // What FTS5 reports for its own tables: SQLITE_CORRUPT_VTAB.
    expect(isDamaged(Object.assign(new Error(), { errcode: 267 }))).toBe(true)
    // A damaged index can also break a rule it should not: SQLITE_CONSTRAINT, without a reason.
    expect(isDamaged(Object.assign(new Error(), { errcode: 19 }))).toBe(true)
    // SQLITE_BUSY, and a missing value, which is a mistake in the code.
    for (const errcode of [5, 1299]) {
      expect(isDamaged(Object.assign(new Error(), { errcode }))).toBe(false)
    }
    expect(isDamaged(new Error('database is locked'))).toBe(false)
  })
})
