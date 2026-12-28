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
// A shorter one is not the list, or not all of it.
const SHORTEST_LIST = 20_000

const DOUBTFUL_SITES = 5
const PROBE_AGAIN = 15 * MINUTE

// In the store's meta.
const LIST_DUE = 'listDueAt'
const LIST_PAUSED = 'listPausedUntil'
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
  /** Whether the list is the next to be asked for proof. It takes turns with the sites. */
  private listsTurn = false
  /** Visits that failed since the connection last proved to work, so perhaps not the sites' fault. */
  private failed: { feed: FeedRow; at: number }[] = []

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
    // A request under way goes on to the next step itself.
    if (run && !this.requesting) this.stepIn(0)
    if (run) return
    try {
      this.setStopped(null)
    } catch (error) {
      this.fail(error)
    }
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
    this.timer = undefined
    try {
      const rest = this.restUntil - performance.now()
      if (rest > 0) return this.stepIn(rest)
      const request = this.nextRequest()
      if (!request) return
      if (this.probeAt === null) this.setStopped(null)
      // onChange may have configured this anew, which also sets the timer for the next step.
      if (!this.running || this.timer) return

      this.requesting = true
      await request()
      this.requesting = false
      if (this.probeAt !== null) this.probeAt = performance.now() + PROBE_AGAIN
      if (this.broken) return
      if (this.running) this.stepIn(SPACING)
      this.deps.onChange()
    } catch (error) {
      this.fail(error)
    }
  }

  private fail(error: unknown): void {
    if (this.broken) return
    this.broken = true
    clearTimeout(this.timer)
    // Without onChange, whose listener would ask the broken store for its counts.
    this.reason = null
    this.deps.onError(error)
  }

  /** What to ask for now. When that is nothing, sets the reason and the next look. */
  private nextRequest(): (() => Promise<void>) | null {
    const { store } = this.deps
    const now = this.deps.now()
    const { feeds, bytes } = store.counts()
    if (bytes >= MAX_INDEX_BYTES) return this.stop('index-full')
    if (!this.driveHasRoom()) return this.stop('drive-full')

    const askList = (): Promise<void> => this.refreshList(feeds > 0)
    const mayAskList = !this.isAhead(LIST_PAUSED, now)
    const listIsDue = mayAskList && !this.isAhead(LIST_DUE, now)
    const visit = (feed: FeedRow): Promise<void> => {
      this.saveCount(now, this.countToday(now) + 1)
      return this.visit(feed)
    }

    if (this.probeAt !== null || this.inDoubt()) {
      const wait = (this.probeAt ?? 0) - performance.now()
      if (wait > 0) return this.stop('offline', wait)
      // The feeds due may well be dead ones. Whether the day's limit is reached does not matter.
      const site = store.healthyFeed() ?? store.nextFeed(now)
      const onlyList = this.probeAt !== null && !site
      if (mayAskList && (this.listsTurn || onlyList)) return askList
      if (site) {
        return async () => {
          await visit(site)
          // Still there without proof, which the list did not give either.
          if (this.failed.length) this.goOffline()
        }
      }
      this.goOffline()
      return this.stop('offline', PROBE_AGAIN)
    }
    if (listIsDue && !this.failed.length) return askList
    if (!feeds) return this.stop('no-list')

    // Written this way round, a limit that is no number stops it too.
    const mayVisit = this.countToday(now) < this.perDay
    const feed = mayVisit ? store.nextFeed(now) : null
    if (feed) return () => visit(feed)
    // It waited for the feeds to tell whether the connection works.
    if (listIsDue) return askList
    if (mayVisit) return this.stop('up-to-date')
    return this.stop('daily-limit', Math.min(CHECK_AGAIN, untilTomorrow(now)))
  }

  private driveHasRoom(): boolean {
    try {
      return this.deps.freeBytes() >= MIN_FREE_BYTES
    } catch {
      return false
    }
  }

  /** Whether a time of the list is still to come. */
  private isAhead(key: string, now: number): boolean {
    const time = Number(this.deps.store.getMeta(key))
    // Later than any wait there is means that the clock was wrong. A day of play allows for
    // small corrections.
    return time > now && time <= now + LIST_AGAIN + DAY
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

  /** Not counted as one of the day's feeds. Also shows whether the connection works. */
  private async refreshList(hasList: boolean): Promise<void> {
    const { store, now } = this.deps
    const reply = await this.fetch(SITE_LIST_URL, {
      etag: store.getMeta(LIST_ETAG),
      timeLimitMs: LIST_TIME_LIMIT
    })
    this.listsTurn = false
    const setTime = (key: string, wait: number): void => store.setMeta(key, String(now() + wait))
    const retry = hasList ? DAY : HOUR

    if (reply.kind === 'slow-down') {
      this.connectionWorks()
      const asked = reply.retryAfterMs
      return setTime(LIST_PAUSED, asked ? between(HOUR, asked, LIST_AGAIN) : retry)
    }
    const urls = reply.kind === 'ok' ? parseSiteList(reply.body.toString()) : []
    if (reply.kind === 'unchanged' || urls.length >= SHORTEST_LIST) {
      this.connectionWorks()
      if (reply.kind === 'ok') {
        store.setFeeds(urls)
        store.setMeta(LIST_ETAG, reply.etag ?? '')
      }
      return setTime(LIST_DUE, LIST_AGAIN)
    }
    // In doubt or offline, a list that was due stays due for when the connection is back.
    if (this.probeAt === null && !this.inDoubt()) setTime(LIST_DUE, retry)
  }

  private async visit(feed: FeedRow): Promise<void> {
    const { store } = this.deps
    const { id, url, etag, lastModified, failures } = feed
    const reply = await this.fetch(url, { etag, lastModified })
    const now = this.deps.now()
    this.listsTurn = true

    if (reply.kind === 'failed') {
      // Put off without a failure, so that the next feed gets its turn.
      store.save(id, null, { failures, nextAt: now + DAY })
      if (this.probeAt === null) this.failed.push({ feed, at: now })
      return
    }
    if (reply.kind === 'unchanged') {
      this.connectionWorks()
      return store.save(id, null, { failures: 0, nextAt: now + VISIT_AGAIN })
    }
    if (reply.kind === 'slow-down') {
      this.connectionWorks()
      const asked = reply.retryAfterMs
      const wait = Number.isFinite(asked) ? between(HOUR, asked!, VISIT_AGAIN) : DAY
      return store.save(id, null, { failures, nextAt: now + wait })
    }
    // Answered, so an earlier failure must not be saved over this visit later.
    this.failed = this.failed.filter((earlier) => earlier.feed.id !== id)
    let posts: Post[]
    try {
      posts = readFeed(reply.body, reply.contentType, reply.finalUrl, now)
    } catch {
      return this.saveFailure(feed, now)
    }
    // Without posts it may be the sign-in page of a Wi-Fi network.
    if (posts.length) this.connectionWorks()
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

  /** Whether so many sites failed in a row that the connection has to be checked. */
  private inDoubt(): boolean {
    return new Set(this.failed.map(({ feed }) => hostOf(feed.url))).size >= DOUBTFUL_SITES
  }

  private goOffline(): void {
    this.failed = []
    this.probeAt = performance.now() + PROBE_AGAIN
  }

  /** Told by a real reply of the list or of a feed: the sites that failed did so themselves. */
  private connectionWorks(): void {
    this.probeAt = null
    for (const { feed, at } of this.failed) this.saveFailure(feed, at)
    this.failed = []
  }
}
