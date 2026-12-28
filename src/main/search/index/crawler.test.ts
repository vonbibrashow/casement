import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Crawler } from './crawler'
import type { FetchOptions, FetchResult } from './fetchFeed'
import { SITE_LIST_URL } from './siteList'
import { IndexStore } from './store'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const GB = 1024 ** 3
const NOON = new Date(2026, 5, 10, 12).getTime()

const DEAD: FetchResult = { kind: 'failed', network: true }
const BROKEN: FetchResult = { kind: 'failed', network: false }
const UNCHANGED: FetchResult = { kind: 'unchanged' }

const ok = (body: string, more: Partial<FetchResult> = {}): FetchResult =>
  ({
    kind: 'ok',
    body: Buffer.from(body),
    contentType: '',
    etag: null,
    lastModified: null,
    finalUrl: 'https://moved.example/blog/feed',
    ...more
  }) as FetchResult
const RSS = '<rss><channel><item><title>Rust notes</title><link>1</link></item></channel></rss>'
const siteList = (length: number, name = 'site'): string =>
  Array.from({ length }, (_, i) => `https://${name}${i}.example/feed`).join('\n')

let folder: string
let file: string
let store: IndexStore
let crawler: Crawler
let requests: { url: string; at: number; ended: number; options: FetchOptions }[]
let answer: (url: string) => FetchResult | Promise<FetchResult>
let list: () => FetchResult | Promise<FetchResult>
let free: number
let onChange: ReturnType<typeof vi.fn<() => void>>
let onError: ReturnType<typeof vi.fn<(error: unknown) => void>>

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOON)
  folder = mkdtempSync(join(tmpdir(), 'casement-crawler-'))
  file = join(folder, 'index.db')
  store = IndexStore.open(file)
  requests = []
  answer = () => ok(RSS)
  // Lets a test choose its own few feeds: a list that did not change is not counted again.
  list = () => UNCHANGED
  free = 100 * GB
  onChange = vi.fn()
  onError = vi.fn()
  crawler = create()
})

afterEach(() => {
  crawler.configure({ run: false, perDay: 0 })
  vi.useRealTimers()
  vi.restoreAllMocks()
  store.close()
  rmSync(folder, { recursive: true })
})

function create(): Crawler {
  return new Crawler({
    store,
    fetch: async (url, options = {}) => {
      const request = { url, at: performance.now(), ended: Infinity, options }
      requests.push(request)
      try {
        return await (url === SITE_LIST_URL ? list() : answer(url))
      } finally {
        request.ended = performance.now()
      }
    },
    now: Date.now,
    freeBytes: () => free,
    onChange,
    onError
  })
}

const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
const run = (perDay = 5000): void => crawler.configure({ run: true, perDay })
const pause = (): void => crawler.configure({ run: false, perDay: 5000 })
const addresses = (count: number, name = 'a'): string[] =>
  Array.from({ length: count }, (_, i) => `https://${name}${i}.example/feed`)
const feedRequests = (): typeof requests => requests.filter(({ url }) => url !== SITE_LIST_URL)
const listRequests = (): typeof requests => requests.filter(({ url }) => url === SITE_LIST_URL)

/** Read past the store, which has no reason to show these. */
function rows(): { id: number; url: string; failures: number; next_at: number | null }[] {
  const db = new DatabaseSync(file)
  try {
    return db.prepare('SELECT id, url, failures, next_at FROM feeds').all() as ReturnType<typeof rows>
  } finally {
    db.close()
  }
}
const failures = (): number[] => rows().map((row) => row.failures)

function expectSpacing(): void {
  for (let i = 1; i < requests.length; i++) {
    expect(requests[i].at - requests[i - 1].ended).toBeGreaterThanOrEqual(2 * SECOND)
  }
}

describe('the site list', () => {
  it('is fetched first, and again after 7 days if it changed', async () => {
    list = () => ok(siteList(20_000), { etag: '"v1"' } as Partial<FetchResult>)
    run(3)
    await pass(MINUTE)
    expect(requests[0].url).toBe(SITE_LIST_URL)
    expect(requests[0].options.etag).toBeFalsy()
    // 1.6 MB can take longer than a feed may.
    expect(requests[0].options.timeLimitMs).toBe(MINUTE)
    expect(feedRequests()).toHaveLength(3)
    expect(store.counts().feeds).toBe(20_000)

    await pass(7 * DAY - 2 * MINUTE)
    expect(listRequests()).toHaveLength(1)
    list = () => UNCHANGED
    await pass(HOUR + 2 * MINUTE)
    expect(listRequests()).toHaveLength(2)
    expect(listRequests()[1].options.etag).toBe('"v1"')
    expect(store.counts().feeds).toBe(20_000)

    await pass(6 * DAY)
    expect(listRequests()).toHaveLength(2)
    await pass(DAY + HOUR)
    expect(listRequests()).toHaveLength(3)
  })

  it('is not fetched again by a restart', async () => {
    store.setFeeds(addresses(1))
    run()
    await pass(MINUTE)
    pause()
    crawler = create()
    run()
    await pass(MINUTE)
    expect(listRequests()).toHaveLength(1)
  })

  it.each([
    ['too short', () => ok(siteList(19_999), { etag: '"short"' } as Partial<FetchResult>)],
    ['empty', () => ok('')],
    ['not to be had', () => BROKEN]
  ])('keeps the old one for a day when the new one is %s', async (_, reply) => {
    store.setFeeds(addresses(2, 'old'))
    list = reply
    run()
    await pass(MINUTE)
    expect(store.counts()).toMatchObject({ feeds: 2, visited: 2 })
    await pass(DAY - 2 * MINUTE)
    expect(listRequests()).toHaveLength(1)
    await pass(HOUR + 2 * MINUTE)
    expect(listRequests()).toHaveLength(2)
    expect(listRequests()[1].options.etag).toBeFalsy()
  })

  it('is asked for hourly while there is none', async () => {
    list = () => DEAD
    run()
    await pass(MINUTE)
    expect(crawler.stopped).toBe('no-list')
    await pass(58 * MINUTE)
    expect(listRequests()).toHaveLength(1)
    list = () => ok(siteList(20_000))
    await pass(2 * MINUTE)
    expect(listRequests()).toHaveLength(2)
    expect(crawler.stopped).toBeNull()
    expect(feedRequests().length).toBeGreaterThan(0)
  })

  it('waits as long as its site asks', async () => {
    list = () => ({ kind: 'slow-down', retryAfterMs: 5 * HOUR })
    run()
    await pass(5 * HOUR)
    expect(listRequests()).toHaveLength(1)
    await pass(HOUR)
    expect(listRequests()).toHaveLength(2)
  })
})

describe('pace', () => {
  it('makes one request at a time, 2 seconds after the one before has ended', async () => {
    store.setFeeds(addresses(20))
    const slow = (reply: FetchResult) => () =>
      new Promise<FetchResult>((resolve) => setTimeout(() => resolve(reply), 5 * SECOND))
    list = slow(UNCHANGED)
    answer = slow(ok(RSS))
    run()
    await pass(69 * SECOND)
    expect(requests).toHaveLength(10)
    expectSpacing()
  })

  it('keeps to that when it is configured again and again', async () => {
    store.setFeeds(addresses(50))
    answer = () => new Promise((resolve) => setTimeout(() => resolve(ok(RSS)), 3 * SECOND))
    run()
    for (let i = 0; i < 200; i++) {
      await pass(300)
      if (i % 3 === 0) pause()
      run()
      run()
    }
    expectSpacing()
    // 60 seconds, at 5 seconds each.
    expect(requests.length).toBeGreaterThanOrEqual(12)
  })

  it('keeps to that when the clock jumps', async () => {
    store.setFeeds(addresses(20))
    run()
    for (const jump of [DAY, -2 * DAY, HOUR, -HOUR]) {
      await pass(2500)
      vi.setSystemTime(Date.now() + jump)
      run()
    }
    await pass(10 * SECOND)
    expect(requests.length).toBeGreaterThanOrEqual(8)
    expectSpacing()
  })

  it('stops at the daily limit, which the list does not count for, until the next day', async () => {
    store.setFeeds(addresses(20))
    run(3)
    await pass(11 * HOUR)
    expect(feedRequests()).toHaveLength(3)
    expect(listRequests()).toHaveLength(1)
    expect(crawler.stopped).toBe('daily-limit')
    await pass(HOUR + MINUTE)
    expect(feedRequests()).toHaveLength(6)
    expect(crawler.stopped).toBe('daily-limit')
  })

  it('goes on at once when the speed is raised', async () => {
    store.setFeeds(addresses(20))
    run(3)
    await pass(MINUTE)
    run(5)
    await pass(0)
    expect(feedRequests()).toHaveLength(4)
    expect(crawler.stopped).toBeNull()
    await pass(MINUTE)
    expect(feedRequests()).toHaveLength(5)
  })

  it.each([0, -1, NaN])('visits nothing at %s a day', async (perDay) => {
    store.setFeeds(addresses(2))
    run(perDay)
    await pass(DAY)
    expect(feedRequests()).toHaveLength(0)
    expect(crawler.stopped).toBe('daily-limit')
  })

  it('remembers the count after a restart', async () => {
    store.setFeeds(addresses(20))
    run(3)
    await pass(5 * SECOND)
    pause()
    expect(feedRequests()).toHaveLength(2)
    crawler = create()
    run(3)
    await pass(MINUTE)
    expect(feedRequests()).toHaveLength(3)
  })

  it('gives no new day to a clock that is put back, and still starts the next one', async () => {
    store.setFeeds(addresses(20))
    vi.setSystemTime(new Date(2099, 0, 1, 12))
    run(3)
    await pass(MINUTE)
    vi.setSystemTime(NOON)
    run(3)
    await pass(MINUTE)
    expect(feedRequests()).toHaveLength(3)
    await pass(12 * HOUR)
    expect(feedRequests()).toHaveLength(6)
  })
})

describe('visits', () => {
  it('stores the posts, their links read from where the feed was', async () => {
    store.setFeeds(addresses(1))
    run()
    await pass(MINUTE)
    expect(store.search('rust').map(({ url }) => url)).toEqual(['https://moved.example/blog/1'])
    expect(rows()[0]).toMatchObject({ failures: 0, next_at: NOON + 2 * SECOND + 30 * DAY })
  })

  it('come back after 30 days, asking only for what changed', async () => {
    store.setFeeds(addresses(1))
    answer = () => ok(RSS, { etag: '"e"', lastModified: 'then' } as Partial<FetchResult>)
    run()
    await pass(30 * DAY - HOUR)
    expect(feedRequests()).toHaveLength(1)
    expect(crawler.stopped).toBe('up-to-date')
    answer = () => UNCHANGED
    await pass(2 * HOUR)
    expect(feedRequests()).toHaveLength(2)
    expect(feedRequests()[1].options).toMatchObject({ etag: '"e"', lastModified: 'then' })
    expect(store.counts().posts).toBe(1)

    // The site's reply without validators replaces the old ones.
    answer = () => ok('<rss></rss>')
    await pass(30 * DAY + HOUR)
    expect(feedRequests()[2].options).toMatchObject({ etag: '"e"', lastModified: 'then' })
    await pass(30 * DAY + HOUR)
    expect(feedRequests()[3].options).toMatchObject({ etag: null, lastModified: null })
    // Nor does one without posts remove those there are.
    expect(store.counts().posts).toBe(1)
    expect(failures()).toEqual([0])
  })

  it('after failures wait 1, 2, 4 and 8 days, then 30', async () => {
    store.setFeeds(addresses(1))
    answer = () => BROKEN
    run()
    await pass(80 * DAY)
    const at = feedRequests().map((request) => request.at)
    const days = at.slice(1).map((time, i) => Math.round((time - at[i]) / DAY))
    expect(days).toEqual([1, 2, 4, 8, 30, 30])
  })

  it('that succeed reset the count of failures', async () => {
    const [{ id }] = (store.setFeeds(addresses(1)), rows())
    store.save(id, null, { failures: 3, nextAt: NOON })
    answer = () => UNCHANGED
    run()
    await pass(MINUTE)
    expect(failures()).toEqual([0])
  })

  it.each([
    [2 * DAY, 2 * DAY],
    [0, HOUR],
    [-5, HOUR],
    [90 * DAY, 30 * DAY],
    [null, DAY],
    [NaN, DAY],
    [Infinity, DAY]
  ])('asked to wait %s ms wait %s, which is no failure', async (retryAfterMs, wait) => {
    const [{ id }] = (store.setFeeds(addresses(1)), rows())
    store.save(id, null, { failures: 2, nextAt: NOON })
    answer = () => ({ kind: 'slow-down', retryAfterMs })
    run()
    await pass(MINUTE)
    expect(rows()[0]).toMatchObject({ failures: 2, next_at: NOON + 2 * SECOND + wait })
  })

  it('go on after a feed that makes the reader or the fetcher throw', async () => {
    store.setFeeds(addresses(4))
    let count = 0
    answer = () => {
      count++
      if (count === 1) return ok('', { body: null } as unknown as Partial<FetchResult>)
      if (count === 2) throw new Error('unexpected')
      return ok(RSS)
    }
    run()
    await pass(MINUTE)
    expect(failures().sort()).toEqual([0, 0, 1, 1])
    expect(crawler.stopped).toBe('up-to-date')
    expect(onError).not.toHaveBeenCalled()
  })

  it('do not wait for years after a wrong clock is put right', async () => {
    store.setFeeds(addresses(2))
    vi.setSystemTime(new Date(2099, 0, 1, 12))
    run()
    await pass(MINUTE)
    vi.setSystemTime(NOON)
    await pass(HOUR)
    expect(listRequests()).toHaveLength(2)
    expect(feedRequests()).toHaveLength(4)
    await pass(DAY)
    expect(feedRequests()).toHaveLength(4)
  })
})

describe('the connection', () => {
  it('counts as lost after five sites in a row, none of which has failed', async () => {
    store.setFeeds(addresses(20))
    answer = () => DEAD
    run()
    await pass(9 * SECOND)
    expect(feedRequests()).toHaveLength(4)
    expect(crawler.stopped).toBeNull()
    await pass(4 * SECOND)
    expect(feedRequests()).toHaveLength(5)
    expect(crawler.stopped).toBe('offline')

    await pass(14 * MINUTE)
    run()
    pause()
    run()
    await pass(30 * SECOND)
    expect(feedRequests()).toHaveLength(5)
    expect(crawler.stopped).toBe('offline')
    await pass(MINUTE)
    expect(feedRequests()).toHaveLength(6)
    expect(crawler.stopped).toBe('offline')
    const seen = new Set<unknown>()
    onChange.mockImplementation(() => void seen.add(crawler.stopped))
    await pass(HOUR)
    expect(feedRequests()).toHaveLength(10)
    expect([...seen]).toEqual(['offline'])

    answer = () => BROKEN
    await pass(14 * MINUTE + 30 * SECOND)
    expect(crawler.stopped).toBeNull()
    expect(failures().filter((count) => count === 1)).toHaveLength(2)
    answer = () => ok(RSS)
    await pass(MINUTE)
    expect(crawler.stopped).toBe('up-to-date')

    // The ten that got no answer.
    await pass(DAY)
    expect(store.counts()).toMatchObject({ visited: 20, posts: 20 })
    expect(failures().every((count) => count === 0)).toBe(true)
  })

  it.each([
    ['an answer', (): FetchResult => ok(RSS), 0],
    ['nothing new', (): FetchResult => UNCHANGED, 0],
    ['a refusal', (): FetchResult => BROKEN, 1],
    ['a request to slow down', (): FetchResult => ({ kind: 'slow-down', retryAfterMs: null }), 0]
  ])('works when %s comes first, and the failures count', async (_, reply, own) => {
    store.setFeeds(addresses(9))
    answer = () => (feedRequests().length === 5 ? reply() : DEAD)
    run()
    await pass(9 * SECOND)
    expect(failures().filter(Boolean)).toHaveLength(0)
    await pass(2 * SECOND)
    expect(failures().filter(Boolean)).toHaveLength(4 + own)
    const failed = rows().filter((row) => row.failures)
    expect(failed.every((row) => Math.abs(row.next_at! - NOON - DAY) < MINUTE)).toBe(true)
    // The run starts again: four more are not five.
    await pass(MINUTE)
    expect(crawler.stopped).toBe('up-to-date')
  })

  it('is not judged by several feeds of one site', async () => {
    store.setFeeds(Array.from({ length: 10 }, (_, i) => `https://a.example/${i}`))
    answer = () => DEAD
    run()
    await pass(MINUTE)
    expect(feedRequests()).toHaveLength(10)
    expect(crawler.stopped).toBe('up-to-date')
  })

  it('stays undecided with four sites, asked daily, until the list answers', async () => {
    store.setFeeds(addresses(4))
    answer = () => DEAD
    run()
    await pass(7 * DAY - HOUR)
    expect(feedRequests()).toHaveLength(28)
    expect(failures()).toEqual([0, 0, 0, 0])
    expect(crawler.stopped).toBe('up-to-date')
    await pass(2 * HOUR)
    expect(listRequests()).toHaveLength(2)
    expect(failures()).toEqual([1, 1, 1, 1])
  })

  it('counts the failures of a feed that keeps failing', async () => {
    store.setFeeds(addresses(2))
    answer = (url) => (url.includes('a0') ? DEAD : { kind: 'slow-down', retryAfterMs: HOUR })
    run()
    await pass(16 * DAY)
    expect(rows().find(({ url }) => url.includes('a0'))?.failures).toBe(5)
  })
})

describe('room', () => {
  const size = (bytes: number): void => {
    const counts = store.counts.bind(store)
    vi.spyOn(store, 'counts').mockImplementation(() => ({ ...counts(), bytes }))
  }

  it.each([
    ['index-full', () => size(GB), () => size(GB - 1)],
    ['drive-full', () => void (free = 2 * GB - 1), () => void (free = 2 * GB)]
  ])('stops with %s, looks again hourly and still searches', async (reason, fill, clear) => {
    store.setFeeds(addresses(3))
    run()
    await pass(3 * SECOND)
    expect(requests).toHaveLength(2)
    fill()
    await pass(HOUR)
    expect(requests).toHaveLength(2)
    expect(crawler.stopped).toBe(reason)
    expect(store.search('rust')).toHaveLength(1)
    clear()
    await pass(HOUR)
    expect(store.counts().visited).toBe(3)
  })
})

describe('starting and stopping', () => {
  it('leaves no timers and no reason behind', async () => {
    store.setFeeds(addresses(2))
    run(1)
    await pass(MINUTE)
    expect(crawler.stopped).toBe('daily-limit')
    pause()
    expect(crawler.stopped).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    await pass(2 * DAY)
    expect(feedRequests()).toHaveLength(1)
  })

  it('finishes the feed at hand and then stops', async () => {
    store.setFeeds(addresses(5))
    let finish = (_: FetchResult): void => {}
    answer = () => new Promise((resolve) => (finish = resolve))
    run()
    await pass(3 * SECOND)
    pause()
    finish(ok(RSS))
    await pass(MINUTE)
    expect(store.counts()).toMatchObject({ visited: 1, posts: 1 })
    expect(requests).toHaveLength(2)
    expect(crawler.stopped).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('tells of new counts and reasons, but not of nothing', async () => {
    store.setFeeds(addresses(1))
    const seen: unknown[] = []
    onChange.mockImplementation(() => seen.push([crawler.stopped, store.counts().visited]))
    run()
    await pass(MINUTE)
    expect(seen).toContainEqual([null, 1])
    expect(seen.at(-1)).toEqual(['up-to-date', 1])
    const { length } = seen
    await pass(5 * HOUR)
    run()
    await pass(MINUTE)
    expect(seen).toHaveLength(length)
    pause()
    expect(seen.at(-1)).toEqual([null, 1])
  })

  it('takes a new setting from within onChange', async () => {
    store.setFeeds(addresses(5))
    onChange.mockImplementation(() => {
      if (crawler.stopped === 'daily-limit') run(5)
    })
    run(2)
    await pass(MINUTE)
    expect(feedRequests()).toHaveLength(5)
  })
})

describe('faults of the store', () => {
  it.each(['nextFeed', 'save', 'setMeta', 'counts'] as const)(
    'in %s are told once and end the work',
    async (method) => {
      store.setFeeds(addresses(5))
      const fault = new Error('disk I/O error')
      vi.spyOn(store, method).mockImplementation(() => {
        throw fault
      })
      onChange.mockImplementation(() => void store.counts())
      run()
      await pass(MINUTE)
      expect(onError.mock.calls).toEqual([[fault]])
      const { length } = requests
      run()
      await pass(DAY)
      expect(onError).toHaveBeenCalledTimes(1)
      expect(requests).toHaveLength(length)
      expect(crawler.stopped).toBeNull()
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  it('are told once when they show in onChange', async () => {
    store.setFeeds(addresses(1))
    onChange.mockImplementation(() => {
      if (crawler.stopped) throw new Error('database disk image is malformed')
    })
    run()
    await pass(DAY)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
