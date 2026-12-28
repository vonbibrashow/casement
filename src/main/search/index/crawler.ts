import { hostOf } from '@shared/host'
import type { StopReason } from '@shared/types'
import { readFeed, type Post } from './feed'
import type { fetchFeed, FetchResult } from './fetchFeed'
import { parseSiteList, SITE_LIST_URL } from './siteList'
import type { FeedRow, IndexStore } from './store'

export interface CrawlerDeps {
  store: IndexStore
  fetch: typeof fetchFeed
  /** The computer's clock, which can be wrong and can be put right at any time. */
  now(): number
  freeBytes(): number
  /** `stopped` or the store's counts may have changed. */
  onChange(): void
  /** The store cannot be used any more. Told once; this crawler then stays stopped. */
  onError(error: unknown): void
}

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const GB = 1024 ** 3

const SPACING = 2 * SECOND
const CHECK_AGAIN = HOUR
const VISIT_AGAIN = 30 * DAY
const RETRY_DAYS = [1, 2, 4, 8]
const MAX_INDEX_BYTES = GB
const MIN_FREE_BYTES = 2 * GB

const LIST_AGAIN = 7 * DAY
const LIST_TIME_LIMIT = MINUTE
// A shorter one is not the list, but perhaps the sign-in page of a Wi-Fi network.
const SHORTEST_LIST = 20_000

const OFFLINE_SITES = 5
const PROBE_AGAIN = 15 * MINUTE

// In the store's meta.
const LIST_DUE = 'listDueAt'
const LIST_ETAG = 'listEtag'
const DAY_COUNT = 'dayCount'

const between = (low: number, value: number, high: number): number =>
  Math.min(Math.max(low, value), high)

/** The local day as a number that grows, such as 20261229. */
function dayNumber(time: number): number {
  const date = new Date(time)
  return date.getFullYear() * 10_000 + (date.getMonth() + 1) * 100 + date.getDate()
}

function untilTomorrow(time: number): number {
  const date = new Date(time)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime() - time
}

/** Visits the listed feeds one at a time, for as long as it may run. */
export class Crawler {
  private reason: StopReason | null = null
  private running = false
  private perDay = 0
  private broken = false
  private requesting = false
  private timer: NodeJS.Timeout | undefined
  // These two are by performance.now(), which no change of the clock affects.
  private restUntil = 0
  /** Set while the computer seems to be offline. */
  private probeAt: number | null = null
  /** Feeds in a row that gave no answer, while it is unknown whose fault that is. */
  private unanswered: { feed: FeedRow; at: number }[] = []

  constructor(private readonly deps: CrawlerDeps) {}

  /** Why nothing is being visited; null while visiting, and when told not to run. */
  get stopped(): StopReason | null {
    return this.reason
  }

  /** With `run` false, a request under way is still finished and its posts saved. */
  configure({ run, perDay }: { run: boolean; perDay: number }): void {
    if (this.broken) return
    this.running = run
    this.perDay = perDay
    clearTimeout(this.timer)
    if (!run) this.setStopped(null)
    // A request under way goes on to the next step itself.
    else if (!this.requesting) this.stepIn(0)
  }

  private stepIn(ms: number): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.step(), Math.ceil(ms))
  }

  private setStopped(reason: StopReason | null): void {
    if (this.reason === reason) return
    this.reason = reason
    this.deps.onChange()
  }

  /** The timer comes first, as onChange may configure this anew. */
  private stop(reason: StopReason, ms = CHECK_AGAIN): null {
    this.stepIn(ms)
    this.setStopped(reason)
    return null
  }

  private async step(): Promise<void> {
    try {
      const rest = this.restUntil - performance.now()
      if (rest > 0) return this.stepIn(rest)
      const request = this.nextRequest()
      if (!request) return

      this.requesting = true
      if (this.probeAt === null) this.setStopped(null)
      await request()
      this.requesting = false
      if (this.running) this.stepIn(SPACING)
      this.deps.onChange()
    } catch (error) {
      this.broken = true
      clearTimeout(this.timer)
      // Without onChange, whose listener would ask the broken store for its counts.
      this.reason = null
      this.deps.onError(error)
    }
  }

  /** What to ask for now. When that is nothing, sets the reason and the next look. */
  private nextRequest(): (() => Promise<void>) | null {
    const { store, freeBytes } = this.deps
    const now = this.deps.now()
    const { feeds, bytes } = store.counts()
    if (bytes >= MAX_INDEX_BYTES) return this.stop('index-full')
    if (freeBytes() < MIN_FREE_BYTES) return this.stop('drive-full')

    const untilProbe = (this.probeAt ?? 0) - performance.now()
    if (untilProbe > 0) return this.stop('offline', untilProbe)

    // Later than any wait there is means that the clock was wrong. A day of play allows for
    // small corrections.
    const listDue = Number(store.getMeta(LIST_DUE))
    if (!(listDue > now && listDue <= now + LIST_AGAIN + DAY)) {
      return () => this.refreshList(feeds > 0)
    }
    if (!feeds) return this.stop('no-list')

    const count = this.countToday(now)
    // Written this way round, a limit that is no number stops it too.
    if (!(count < this.perDay)) {
      return this.stop('daily-limit', Math.min(CHECK_AGAIN, untilTomorrow(now)))
    }
    const feed = store.nextFeed(now)
    if (!feed) return this.stop('up-to-date')
    return () => {
      this.saveCount(now, count + 1)
      return this.visit(feed)
    }
  }

  private countToday(now: number): number {
    const [day, count] = (this.deps.store.getMeta(DAY_COUNT) ?? '').split(' ').map(Number)
    const today = dayNumber(now)
    if (!count || day < today) return 0
    // A clock put back brings no new day, but tomorrow has to be one.
    if (day > today) this.saveCount(now, count)
    return count
  }

  private saveCount(now: number, count: number): void {
    this.deps.store.setMeta(DAY_COUNT, `${dayNumber(now)} ${count}`)
  }

  private async fetch(...request: Parameters<typeof fetchFeed>): Promise<FetchResult> {
    try {
      return await this.deps.fetch(...request)
    } catch {
      return { kind: 'failed', network: false }
    } finally {
      this.restUntil = performance.now() + SPACING
    }
  }

  /** Not counted as one of the day's feeds. */
  private async refreshList(hasList: boolean): Promise<void> {
    const { store, now } = this.deps
    const reply = await this.fetch(SITE_LIST_URL, {
      etag: store.getMeta(LIST_ETAG),
      timeLimitMs: LIST_TIME_LIMIT
    })
    if (reply.kind !== 'failed' || !reply.network) this.connectionWorks()

    let wait = hasList ? DAY : HOUR
    if (reply.kind === 'unchanged') wait = LIST_AGAIN
    else if (reply.kind === 'slow-down' && reply.retryAfterMs) {
      wait = between(HOUR, reply.retryAfterMs, LIST_AGAIN)
    } else if (reply.kind === 'ok') {
      const urls = parseSiteList(reply.body.toString())
      if (urls.length >= SHORTEST_LIST) {
        store.setFeeds(urls)
        store.setMeta(LIST_ETAG, reply.etag ?? '')
        wait = LIST_AGAIN
      }
    }
    store.setMeta(LIST_DUE, String(now() + wait))
  }

  private async visit(feed: FeedRow): Promise<void> {
    const { store } = this.deps
    const { id, url, etag, lastModified, failures } = feed
    const reply = await this.fetch(url, { etag, lastModified })
    const now = this.deps.now()
    if (reply.kind === 'failed' && reply.network) return this.noAnswer(feed, now)
    this.connectionWorks()

    if (reply.kind === 'failed') return this.saveFailure(feed, now)
    if (reply.kind === 'unchanged') {
      return store.save(id, null, { failures: 0, nextAt: now + VISIT_AGAIN })
    }
    if (reply.kind === 'slow-down') {
      const asked = reply.retryAfterMs
      const wait = Number.isFinite(asked) ? between(HOUR, asked!, VISIT_AGAIN) : DAY
      return store.save(id, null, { failures, nextAt: now + wait })
    }
    let posts: Post[]
    try {
      posts = readFeed(reply.body, reply.contentType, reply.finalUrl, now)
    } catch {
      return this.saveFailure(feed, now)
    }
    store.save(id, posts, {
      etag: reply.etag,
      lastModified: reply.lastModified,
      failures: 0,
      nextAt: now + VISIT_AGAIN
    })
  }

  private saveFailure({ id, failures }: FeedRow, at: number): void {
    const days = RETRY_DAYS[failures]
    const nextAt = at + (days ? days * DAY : VISIT_AGAIN)
    this.deps.store.save(id, null, { failures: failures + 1, nextAt })
  }

  /** The site may be gone or this computer offline: five sites in a row mean the latter. */
  private noAnswer(feed: FeedRow, at: number): void {
    // Put off without a failure, so that the next feed gets its turn.
    this.deps.store.save(feed.id, null, { failures: feed.failures, nextAt: at + DAY })
    if (this.probeAt === null) {
      this.unanswered.push({ feed, at })
      const sites = new Set(this.unanswered.map((earlier) => hostOf(earlier.feed.url)))
      if (sites.size < OFFLINE_SITES) return
      this.unanswered = []
    }
    this.probeAt = performance.now() + PROBE_AGAIN
  }

  /** Something answered, so the sites that did not are at fault themselves. */
  private connectionWorks(): void {
    this.probeAt = null
    for (const { feed, at } of this.unanswered) this.saveFailure(feed, at)
    this.unanswered = []
  }
}
