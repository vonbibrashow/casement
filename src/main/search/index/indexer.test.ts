import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FetchResult } from './fetchFeed'
import { Indexer } from './indexer'
import type { FromIndex } from './messages'
import { SITE_LIST_URL } from './siteList'
import { IndexStore } from './store'

const SECOND = 1000
const MINUTE = 60 * SECOND
const DAMAGED = Object.assign(new Error('malformed'), { errcode: 11 })
const DISK_FULL = Object.assign(new Error('full'), { errcode: 13 })

let folder: string
let file: string
let sent: FromIndex[]
let exit: ReturnType<typeof vi.fn<(code: number) => void>>
let requests: string[]
let answer: () => FetchResult | Promise<FetchResult>
let indexer: Indexer

const feed = (): FetchResult => ({
  kind: 'ok',
  body: Buffer.from('<rss><channel><item><title>Rye bread</title><link>https://a.example/rye</link></item></channel></rss>'),
  contentType: '',
  etag: null,
  lastModified: null,
  finalUrl: 'https://a.example/feed'
})

/** An index with some feeds, so that the site list is not needed first. */
function fill(feeds = 50, posts = 1): void {
  const store = IndexStore.open(file)
  store.setFeeds(Array.from({ length: feeds }, (_, i) => `https://a${i}.example/feed`))
  store.setMeta('listDueAt', String(Date.now() + 24 * 60 * MINUTE))
  const saved = Array.from({ length: posts }, (_, i) => ({
    url: `https://b.example/${i}`,
    title: 'Rust notes',
    text: 'word '.repeat(300),
    date: null
  }))
  store.save(1, saved, { failures: 0, nextAt: Date.now() + 60 * MINUTE })
  store.close()
}

beforeEach(() => {
  vi.useFakeTimers()
  folder = mkdtempSync(join(tmpdir(), 'casement-indexer-'))
  file = join(folder, 'search-index.db')
  sent = []
  requests = []
  exit = vi.fn()
  answer = feed
  indexer = new Indexer({
    file,
    fetch: async (url) => {
      requests.push(url)
      return answer()
    },
    now: Date.now,
    freeBytes: () => 1e12,
    send: (message) => sent.push(message),
    exit
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  if (!exit.mock.calls.length) indexer.receive({ kind: 'delete' })
  vi.useRealTimers()
  rmSync(folder, { recursive: true, force: true })
})

const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
const configure = (run: boolean, perDay: 500 | 5000 = 5000): void =>
  indexer.receive({ kind: 'configure', run, perDay })
const search = (query: string, id = 1): FromIndex => {
  indexer.receive({ kind: 'search', id, query })
  return sent.at(-1)!
}
const statuses = (): FromIndex[] => sent.filter(({ kind }) => kind === 'status')

it('visits feeds only while it may, and answers searches either way', async () => {
  fill()
  configure(false)
  await pass(MINUTE)
  expect(requests).toEqual([])
  expect(search('rust', 7)).toMatchObject({ kind: 'results', id: 7, results: [{ title: 'Rust notes' }] })
  configure(true)
  await pass(SECOND)
  expect(requests).toHaveLength(1)
  expect(search('rye', 8)).toMatchObject({ kind: 'results', id: 8, results: [{ title: 'Rye bread' }] })
})

it('searches for no more than 300 characters', () => {
  configure(false)
  const asked = vi.spyOn(IndexStore.prototype, 'search')
  search('😀'.repeat(400))
  expect(asked).toHaveBeenCalledWith('😀'.repeat(300))
})

describe('the status', () => {
  it('is sent at most once a second, only when changed, and the last one arrives', async () => {
    fill()
    const counts = vi.spyOn(IndexStore.prototype, 'counts')
    for (let i = 0; i < 20; i++) configure(false)
    await pass(0)
    expect(statuses()).toEqual([
      { kind: 'status', feeds: 50, visited: 1, posts: 1, bytes: expect.any(Number), stopped: null }
    ])
    expect(counts).toHaveBeenCalledTimes(1)
    configure(false)
    await pass(MINUTE)
    expect(statuses()).toHaveLength(1)

    let visited = 1
    counts.mockImplementation(() => ({ feeds: 50, visited, posts: 1, bytes: 1 }))
    for (let i = 0; i < 30; i++) {
      visited++
      configure(false)
      await pass(100)
    }
    expect(statuses().length).toBeLessThanOrEqual(5)
    await pass(SECOND)
    expect(statuses().at(-1)).toMatchObject({ visited: 31 })
    expect(statuses().length).toBeLessThanOrEqual(5)
  })

  it('says why nothing is visited', async () => {
    fill(0, 0)
    configure(true)
    await pass(SECOND)
    expect(statuses().at(-1)).toMatchObject({ stopped: 'no-list' })
  })
})

describe('trouble', () => {
  it('in one search fails that search only, without saying what was searched', () => {
    configure(false)
    vi.spyOn(IndexStore.prototype, 'search').mockImplementationOnce((query) => {
      throw new Error(query)
    })
    expect(search('secret', 3)).toEqual({ kind: 'search-failed', id: 3 })
    expect(search('rye', 4)).toMatchObject({ kind: 'results', id: 4 })
    expect(exit).not.toHaveBeenCalled()
  })

  it('with the file itself makes a new index and goes on', async () => {
    fill(50, 20)
    // The first page says what the file is, so it still opens.
    writeFileSync(file, readFileSync(file).fill(0xff, 4096))
    configure(false)
    expect(search('rust', 5)).toEqual({ kind: 'search-failed', id: 5 })
    expect(exit).not.toHaveBeenCalled()
    expect(search('rust', 6)).toEqual({ kind: 'results', id: 6, results: [] })
    await pass(2 * SECOND)
    expect(statuses().at(-1)).toMatchObject({ feeds: 0, posts: 0 })
  })

  it.each(['save', 'counts'] as const)('with the file in %s keeps the configuration', async (method) => {
    fill()
    configure(true)
    await pass(500)
    vi.spyOn(IndexStore.prototype, method).mockImplementationOnce(() => {
      throw DAMAGED
    })
    await pass(10 * SECOND)
    expect(exit).not.toHaveBeenCalled()
    expect(requests.at(-1)).toBe(SITE_LIST_URL)
  })

  it('ends the process when the file is damaged again soon', async () => {
    configure(false)
    vi.spyOn(IndexStore.prototype, 'search').mockImplementation(() => {
      throw DAMAGED
    })
    search('rye')
    expect(exit).not.toHaveBeenCalled()
    await pass(9 * MINUTE)
    search('rye')
    expect(exit.mock.calls).toEqual([[1]])
  })

  it('makes a new index again when the damage was long ago', async () => {
    configure(false)
    vi.spyOn(IndexStore.prototype, 'search').mockImplementation(() => {
      throw DAMAGED
    })
    search('rye')
    await pass(11 * MINUTE)
    search('rye')
    expect(exit).not.toHaveBeenCalled()
  })

  it.each(['save', 'counts'] as const)('of another kind in %s ends the process and deletes nothing', async (method) => {
    fill()
    vi.spyOn(IndexStore.prototype, method).mockImplementation(() => {
      throw DISK_FULL
    })
    configure(true)
    await pass(SECOND)
    expect(exit).toHaveBeenCalledWith(1)
    vi.restoreAllMocks()
    const store = IndexStore.open(file)
    expect(store.counts()).toMatchObject({ feeds: 50, posts: 1 })
    store.close()
  })

  it('when opening ends the process', () => {
    mkdirSync(file)
    configure(true)
    expect(exit.mock.calls).toEqual([[1]])
  })

  it('is not made by a visit that ends after the file was replaced', async () => {
    fill()
    let finish = (_reply: FetchResult): void => {}
    answer = () => new Promise((resolve) => (finish = resolve))
    configure(true)
    await pass(SECOND)
    expect(requests).toHaveLength(1)
    vi.spyOn(IndexStore.prototype, 'search').mockImplementationOnce(() => {
      throw DAMAGED
    })
    search('rye')
    await pass(5 * SECOND)
    configure(true)
    await pass(5 * SECOND)
    // One request at a time, also across the two crawlers.
    expect(requests).toHaveLength(1)
    finish(feed())
    await pass(1999)
    expect(requests).toHaveLength(1)
    await pass(SECOND)
    expect(requests.at(-1)).toBe(SITE_LIST_URL)
    expect(exit).not.toHaveBeenCalled()
    expect(statuses().at(-1)).toMatchObject({ feeds: 0, posts: 0 })
  })

  it('lets a pause during a visit hold for the new file too', async () => {
    fill()
    let finish = (_reply: FetchResult): void => {}
    answer = () => new Promise((resolve) => (finish = resolve))
    configure(true)
    await pass(SECOND)
    vi.spyOn(IndexStore.prototype, 'search').mockImplementationOnce(() => {
      throw DAMAGED
    })
    const saved = vi.spyOn(IndexStore.prototype, 'save')
    search('rye')
    await pass(SECOND)
    configure(false)
    finish(feed())
    await pass(MINUTE)
    expect(requests).toHaveLength(1)
    expect(saved.mock.calls.filter(([, posts]) => posts === null)).toEqual([])
    configure(true)
    await pass(SECOND)
    expect(requests.at(-1)).toBe(SITE_LIST_URL)
  })
})

describe('deleting', () => {
  const left = (): string[] => [file, `${file}-wal`, `${file}-shm`].filter((path) => existsSync(path))

  it('removes the files and then ends the process', async () => {
    fill()
    answer = () => new Promise(() => {})
    configure(true)
    await pass(SECOND)
    expect(left()).toHaveLength(3)
    exit.mockImplementation(() => expect(left()).toEqual([]))
    indexer.receive({ kind: 'delete' })
    expect(exit.mock.calls).toEqual([[0]])
    expect(left()).toEqual([])
  })

  it('works on an index that cannot be opened', () => {
    writeFileSync(file, 'something else')
    indexer.receive({ kind: 'delete' })
    expect(exit.mock.calls).toEqual([[0]])
    expect(left()).toEqual([])
  })

  it('says so when the files stay', () => {
    mkdirSync(file)
    indexer.receive({ kind: 'delete' })
    expect(exit.mock.calls).toEqual([[1]])
  })
})
