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
    freeBytes: () => {
      // The drive does not say.
      if (Number.isNaN(free)) throw new Error('EIO')
      return free
    },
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

  it.each([DEAD, BROKEN])('after failures like %o wait 1, 2, 4 and 8 days, then 30', async (failure) => {
    store.setFeeds(addresses(2))
    // The other site shows that the connection works.
    answer = (url) => (url.includes('a0') ? failure : { kind: 'slow-down', retryAfterMs: 12 * HOUR })
    run()
    await pass(80 * DAY)
    const at = requests.filter(({ url }) => url.includes('a0')).map((request) => request.at)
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
  const LIST = 'list'
  const SITE = 'site'
  const order = (from = 0): string[] =>
    requests.slice(from).map(({ url }) => (url === SITE_LIST_URL ? LIST : SITE))
  const lost = (kind: 'dead' | 'sign-in page'): void => {
    list = answer = () => (kind === 'dead' ? DEAD : BROKEN)
  }

  /** Five sites, the list and one more site give no proof: offline from the 16th second on. */
  async function goOffline(): Promise<void> {
    run()
    await pass(SECOND)
    lost('dead')
    await pass(15 * SECOND + 500)
    expect(order()).toEqual([LIST, SITE, SITE, SITE, SITE, SITE, LIST, SITE])
    expect(crawler.stopped).toBe('offline')
  }

  /** Sites visited before: they have a post, and are not due for 20 days. */
  function addHealthy(count: number, others: string[]): void {
    const healthy = addresses(count, 'healthy')
    store.setFeeds([...healthy, ...others])
    for (const { id, url } of rows()) {
      if (!healthy.includes(url)) continue
      const post = { url, title: 'Rust', text: '', date: null }
      store.save(id, [post], { failures: 0, nextAt: NOON + 20 * DAY })
    }
  }
  const isHealthy = ({ url }: { url: string }): boolean => url.includes('healthy')

  it.each([
    ['gives no proof', (): FetchResult => DEAD, 2],
    ['asked for a pause', (): FetchResult => ({ kind: 'slow-down', retryAfterMs: DAY }), 1]
  ])('asks a healthy site when the list %s, over the limit too', async (_, reply, lists) => {
    addHealthy(1, addresses(20))
    const seen = new Set<unknown>()
    onChange.mockImplementation(() => void seen.add(crawler.stopped))
    list = reply
    answer = (url) => (isHealthy({ url }) ? ok(RSS, { etag: '"e"' } as Partial<FetchResult>) : DEAD)
    run(5)
    await pass(MINUTE)
    expect(listRequests()).toHaveLength(lists)
    expect(feedRequests().map(isHealthy)).toEqual([false, false, false, false, false, true])
    expect(failures().filter((count) => count === 1)).toHaveLength(5)
    expect([...seen]).toEqual([null, 'daily-limit'])
    expect(rows().find(isHealthy)!.next_at).toBeGreaterThan(NOON + 30 * DAY)
    expectSpacing()

    // It counts for the day.
    run(6)
    await pass(MINUTE)
    expect(feedRequests()).toHaveLength(6)
    run(7)
    await pass(MINUTE)
    expect(feedRequests()).toHaveLength(7)
  })

  it('is lost when healthy sites do not answer; they are asked in turn with the list', async () => {
    addHealthy(30, addresses(20))
    // The healthy ones are the first 30 of the 50, and each pick lands on another one.
    let picks = 0
    vi.spyOn(Math, 'random').mockImplementation(() => ((picks++ % 30) + 0.5) / 50)
    run(5)
    await pass(SECOND)
    lost('dead')
    await pass(2 * HOUR)
    expect(crawler.stopped).toBe('offline')
    const probes = requests.slice(6)
    expect(order(6)).toEqual([LIST, SITE, LIST, SITE, LIST, SITE, LIST, SITE, LIST])
    const asked = probes.filter(isHealthy)
    expect(asked).toHaveLength(4)
    expect(new Set(asked.map(({ url }) => url)).size).toBe(4)
    expect(failures().every((count) => count === 0)).toBe(true)
    // Put off for a day like any other, with its posts kept.
    const { next_at } = rows().find(({ url }) => url === asked.at(-1)!.url)!
    expect(next_at).toBeGreaterThan(NOON + DAY)
    expect(next_at).toBeLessThan(NOON + 2 * DAY)
    expect(store.counts().posts).toBe(30)

    answer = () => UNCHANGED
    await pass(15 * MINUTE)
    expect(crawler.stopped).toBe('daily-limit')
  })

  it('is lost when the healthy site is one of the five and shows a page without posts', async () => {
    addHealthy(5, [])
    vi.setSystemTime(NOON + 20 * DAY)
    run()
    await pass(SECOND)
    lost('dead')
    await pass(12 * SECOND)
    answer = () => ok('<html></html>')
    await pass(4 * SECOND)
    expect(order(6)).toEqual([LIST, SITE])
    expect(crawler.stopped).toBe('offline')
  })

  it('keeps asking the list when there is no site to ask', async () => {
    store.setFeeds(addresses(5))
    run()
    await pass(SECOND)
    lost('dead')
    await pass(HOUR + MINUTE)
    expect(order(6)).toEqual([LIST, LIST, LIST, LIST, LIST])
    expect(crawler.stopped).toBe('offline')
    list = () => UNCHANGED
    await pass(15 * MINUTE)
    expect(crawler.stopped).toBe('up-to-date')
  })

  it.each([DEAD, BROKEN])('asks for the list after five sites fail with %o', async (failure) => {
    store.setFeeds(addresses(12))
    list = () => ok(siteList(20_000, 'a'), { etag: '"v1"' } as Partial<FetchResult>)
    answer = () => failure
    const seen = new Set<unknown>()
    onChange.mockImplementation(() => void seen.add(crawler.stopped))
    run()
    await pass(SECOND)
    list = () => UNCHANGED
    await pass(10 * SECOND)
    expect(failures().filter(Boolean)).toHaveLength(0)
    await pass(2 * SECOND)
    expect(order()).toEqual([LIST, SITE, SITE, SITE, SITE, SITE, LIST])
    expect(requests[6].options.etag).toBe('"v1"')
    const failed = rows().filter((row) => row.failures === 1)
    expect(failed).toHaveLength(5)
    // Counted from when they failed.
    const times = requests.slice(1, 6).map(({ at }) => at - requests[0].at + NOON + DAY)
    expect(failed.map((row) => row.next_at).sort()).toEqual(times)

    await pass(12 * SECOND)
    expect(order(7)).toEqual([SITE, SITE, SITE, SITE, SITE, LIST])
    expect([...seen]).toEqual([null])
    expectSpacing()
  })

  it('takes a new list from such a check, and the next one is due a week later', async () => {
    store.setFeeds(addresses(6))
    run()
    answer = () => DEAD
    await pass(SECOND)
    list = () => ok(siteList(20_000, 'new'), { etag: '"new"' } as Partial<FetchResult>)
    await pass(12 * SECOND)
    expect(store.counts().feeds).toBe(20_000)
    answer = () => UNCHANGED
    run(10)
    await pass(7 * DAY - MINUTE)
    expect(listRequests()).toHaveLength(2)
    await pass(HOUR)
    expect(listRequests()).toHaveLength(3)
    expect(listRequests()[2].options.etag).toBe('"new"')
  })

  it('is lost when the list gives no proof either, and no site has failed', async () => {
    store.setFeeds(addresses(20))
    await goOffline()
    await pass(14 * MINUTE)
    run()
    pause()
    run()
    await pass(30 * SECOND)
    expect(requests).toHaveLength(8)
    expect(crawler.stopped).toBe('offline')

    // Sites and the list are asked in turn.
    const seen = new Set<unknown>()
    onChange.mockImplementation(() => void seen.add(crawler.stopped))
    await pass(HOUR)
    expect(order(8)).toEqual([LIST, SITE, LIST, SITE])
    expect([...seen]).toEqual(['offline'])
    const probes = requests.slice(7)
    for (let i = 1; i < probes.length; i++) {
      expect(probes[i].at - probes[i - 1].ended).toBeGreaterThanOrEqual(15 * MINUTE)
    }

    list = () => UNCHANGED
    answer = () => ok(RSS)
    await pass(30 * MINUTE)
    expect(crawler.stopped).toBe('up-to-date')
    // Those that gave no answer.
    await pass(DAY)
    expect(store.counts()).toMatchObject({ visited: 20, posts: 20 })
    expect(failures().every((count) => count === 0)).toBe(true)
  })

  it('is not proved by a sign-in page, on which no site fails', async () => {
    store.setFeeds(addresses(40))
    run()
    await pass(SECOND)
    lost('sign-in page')
    list = () => ok('<html><body>Sign in</body></html>')
    await pass(DAY / 2)
    expect(crawler.stopped).toBe('offline')
    expect(failures().every((count) => count === 0)).toBe(true)
    expect(requests.length).toBeLessThan(60)
  })

  it.each<[string, () => void]>([
    ['the list', () => void (list = () => UNCHANGED)],
    ['the list asking to slow down', () => void (list = () => ({ kind: 'slow-down', retryAfterMs: null }))],
    ['a new list', () => void (list = () => ok(siteList(20_000)))],
    ['a site with posts', () => void (answer = () => ok(RSS))],
    ['a site with nothing new', () => void (answer = () => UNCHANGED)],
    ['a site asking to slow down', () => void (answer = () => ({ kind: 'slow-down', retryAfterMs: null }))]
  ])('is back with proof from %s', async (from, prove) => {
    store.setFeeds(addresses(20))
    await goOffline()
    prove()
    // The list has the first turn.
    await pass(from.includes('site') ? 30 * MINUTE : 15 * MINUTE)
    expect(requests.length).toBeGreaterThan(8)
    expect(crawler.stopped).not.toBe('offline')
    expect(failures().filter(Boolean)).toHaveLength(0)
  })

  it.each<[string, () => void]>([
    ['a list too short', () => void (list = () => ok(siteList(19_999)))],
    ['a page of links', () => void (list = () => ok(`\uFEFF\n <pre>\n${siteList(20_000)}`))],
    ['a site without posts', () => void (answer = () => ok('<html></html>'))],
    ['a failing site', () => void (answer = () => BROKEN)]
  ])('is not back with %s, and the next probe waits', async (_, reply) => {
    store.setFeeds(addresses(20))
    await goOffline()
    reply()
    await pass(HOUR + MINUTE)
    expect(order(8)).toEqual([LIST, SITE, LIST, SITE])
    expect(crawler.stopped).toBe('offline')
  })

  it.each<[string, () => FetchResult, number]>([
    ['an answer', () => ok(RSS), 4],
    ['nothing new', () => UNCHANGED, 4],
    ['a request to slow down', () => ({ kind: 'slow-down', retryAfterMs: null }), 4],
    ['a page without posts', () => ok('<html></html>'), 0]
  ])('judges four failures by what comes next: %s', async (_, reply, counted) => {
    store.setFeeds(addresses(5))
    answer = () => (feedRequests().length === 5 ? reply() : DEAD)
    run()
    await pass(9 * SECOND)
    expect(failures().filter(Boolean)).toHaveLength(0)
    await pass(2 * SECOND)
    expect(failures().filter(Boolean)).toHaveLength(counted)
    await pass(MINUTE)
    expect(listRequests()).toHaveLength(1)
  })

  it('is not judged by several feeds of one site', async () => {
    store.setFeeds(Array.from({ length: 10 }, (_, i) => `https://a.example/${i}`))
    answer = () => DEAD
    run()
    await pass(MINUTE)
    expect(order()).toEqual([LIST, ...Array<string>(10).fill(SITE)])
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

  it('forgets the doubt about a site that has answered since, with or without posts', async () => {
    store.setFeeds(addresses(1))
    answer = () => (feedRequests().length === 1 ? DEAD : ok('<rss></rss>'))
    run()
    await pass(7 * DAY + HOUR)
    expect(feedRequests()).toHaveLength(2)
    expect(listRequests()).toHaveLength(2)
    expect(failures()).toEqual([0])
  })

  it('keeps a due list due through checks and probes that fail', async () => {
    store.setFeeds(addresses(2))
    run()
    await pass(7 * DAY - HOUR)
    store.setFeeds(addresses(40))
    run(5)
    lost('dead')
    // The day's five sites fail, and with nothing left to visit the due list is asked alone.
    await pass(2 * HOUR)
    expect(crawler.stopped).toBe('offline')
    const { length } = listRequests()
    expect(length).toBeGreaterThan(3)
    list = () => UNCHANGED
    await pass(16 * MINUTE)
    expect(listRequests()).toHaveLength(length + 1)
    expect(crawler.stopped).toBe('daily-limit')
    await pass(6 * DAY)
    expect(listRequests().length).toBeLessThan(length + 8)
  })

  it('has a due list wait while sites fail, and then asks it once for both', async () => {
    store.setFeeds(addresses(20))
    run()
    await pass(SECOND)
    lost('dead')
    await pass(6 * SECOND)
    expect(order()).toEqual([LIST, SITE, SITE, SITE])
    vi.setSystemTime(Date.now() + 7 * DAY)
    await pass(9 * SECOND + 500)
    expect(order()).toEqual([LIST, SITE, SITE, SITE, SITE, SITE, LIST, SITE])
    expect(crawler.stopped).toBe('offline')
  })

  it.each([
    ['in doubt', 12 * SECOND, [LIST, SITE, LIST, SITE]],
    ['offline', 30 * MINUTE + 12 * SECOND, [LIST, SITE, LIST, SITE, LIST, SITE]]
  ])('asks a due list that failed while %s again once a site gives proof', async (_, wait, asked) => {
    store.setFeeds(addresses(20))
    run()
    await pass(SECOND)
    vi.setSystemTime(Date.now() + 7 * DAY - 5 * SECOND)
    lost('dead')
    await pass(wait)
    answer = () => UNCHANGED
    await pass(6 * SECOND)
    expect(order(6)).toEqual(asked)
  })

  it('leaves a list that asked for a pause alone, and asks sites instead', async () => {
    store.setFeeds(addresses(40))
    list = () => ({ kind: 'slow-down', retryAfterMs: 2 * HOUR })
    run()
    await pass(SECOND)
    lost('dead')
    await pass(HOUR)
    expect(order()).toEqual([LIST, ...Array<string>(9).fill(SITE)])
    expect(crawler.stopped).toBe('offline')
    await pass(HOUR + 40 * MINUTE)
    expect(listRequests().length).toBeGreaterThan(1)
    expect(listRequests()[1].at - listRequests()[0].ended).toBeGreaterThanOrEqual(2 * HOUR)
  })

  it('asks hourly for a missing list, whatever its reply', async () => {
    list = () => BROKEN
    run()
    await pass(5 * HOUR + MINUTE)
    expect(crawler.stopped).toBe('no-list')
    expect(requests).toHaveLength(6)
  })
})

describe('room', () => {
  const size = (bytes: number): void => {
    const counts = store.counts.bind(store)
    vi.spyOn(store, 'counts').mockImplementation(() => ({ ...counts(), bytes }))
  }

  it.each([
    ['index-full', () => size(GB), () => size(GB - 1)],
    ['drive-full', () => void (free = 2 * GB - 1), () => void (free = 2 * GB)],
    ['drive-full', () => void (free = NaN), () => void (free = 2 * GB)]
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
    expect(onError).not.toHaveBeenCalled()
    clear()
    await pass(HOUR)
    expect(store.counts().visited).toBe(3)
  })
})

describe('starting and stopping', () => {
  it.each([
    ['stopped', () => pause()],
    ['slowed down', () => run(1)]
  ])('makes no request when %s by the onChange just before it', async (_, configure) => {
    store.setFeeds(addresses(5))
    run(1)
    await pass(MINUTE)
    expect(crawler.stopped).toBe('daily-limit')
    onChange.mockImplementation(() => {
      if (crawler.stopped === null) configure()
    })
    run(5)
    await pass(MINUTE)
    expect(feedRequests()).toHaveLength(1)
    expect(onError).not.toHaveBeenCalled()
  })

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

  it('are told once when they show in an onChange that configure causes', async () => {
    store.setFeeds(addresses(1))
    run(0)
    await pass(MINUTE)
    const fault = new Error('database disk image is malformed')
    onChange.mockImplementation(() => {
      throw fault
    })
    expect(pause).not.toThrow()
    run()
    await pass(DAY)
    expect(onError.mock.calls).toEqual([[fault]])
    expect(feedRequests()).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([false, true])('are told once when configure meets one during a probe, again: %s', async (again) => {
    store.setFeeds(addresses(20))
    list = () => DEAD
    answer = () => DEAD
    run()
    await pass(MINUTE)
    expect(crawler.stopped).toBe('offline')
    let finish = (_: FetchResult): void => {}
    answer = () => new Promise((resolve) => (finish = resolve))
    await pass(15 * MINUTE)

    const fault = new Error('disk I/O error')
    const fail = (): never => {
      throw fault
    }
    onChange.mockClear()
    onChange.mockImplementationOnce(fail)
    if (again) vi.spyOn(store, 'save').mockImplementation(fail)
    pause()
    finish(DEAD)
    await pass(DAY)
    expect(onError.mock.calls).toEqual([[fault]])
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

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
