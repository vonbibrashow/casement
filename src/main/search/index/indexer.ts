import { retryWhileLockedSync } from '../../atomicWrite'
import { Crawler, type CrawlerDeps } from './crawler'
import type { FromIndex, ToIndex } from './messages'
import { deleteIndex, IndexStore, isDamaged } from './store'

export interface IndexerDeps extends Pick<CrawlerDeps, 'fetch' | 'now' | 'freeBytes'> {
  file: string
  send(message: FromIndex): void
  /** Ends the process at once. Anything but 0 means trouble. */
  exit(code: number): void
}

const QUERY_LENGTH = 300
const STATUS_SPACING = 1000
const REQUEST_SPACING = 2000
// Damage that comes back sooner has a cause that a new file does not cure.
const REBUILD_AGAIN = 10 * 60 * 1000

const removeFiles = (file: string): void => retryWhileLockedSync(() => deleteIndex(file))

/** The work of the index process: keeps the index, lets it grow and answers searches. */
export class Indexer {
  /** Opened when first needed: an index that does not open can still be deleted. */
  private open: { store: IndexStore; crawler: Crawler } | null = null
  private config = { run: false, perDay: 0 }
  private rebuiltAt = -Infinity
  private lastStatus = ''
  private statusAt = -Infinity
  private statusTimer: NodeJS.Timeout | undefined
  /** Over when the last request is, and the pause after it. */
  private turn: Promise<unknown> = Promise.resolve()
  /** Set while a new crawler has to wait for the last request of the one before it. */
  private crawlerWaits = false

  constructor(private readonly deps: IndexerDeps) {}

  receive(message: ToIndex): void {
    if (message.kind === 'delete') return this.delete()
    try {
      const { store, crawler } = (this.open ??= this.openIndex())
      if (message.kind === 'search') return this.search(store, message.id, message.query)
      this.config = { run: message.run, perDay: message.perDay }
      if (!this.crawlerWaits) crawler.configure(this.config)
      this.changed()
    } catch {
      this.deps.exit(1)
    }
  }

  private openIndex(): { store: IndexStore; crawler: Crawler } {
    const store = IndexStore.open(this.deps.file)
    const crawler = new Crawler({
      store,
      fetch: this.fetch,
      now: this.deps.now,
      freeBytes: this.deps.freeBytes,
      onChange: () => this.changed(),
      onError: (error) => {
        // After a rebuild the old crawler ends here, at its next use of the store that was closed.
        if (this.open?.store === store) this.storeFailed(error)
      }
    })
    return { store, crawler }
  }

  private readonly fetch: CrawlerDeps['fetch'] = (...request) => {
    const reply = this.deps.fetch(...request)
    const rest = (): Promise<void> => new Promise((done) => setTimeout(done, REQUEST_SPACING))
    this.turn = reply.then(rest, rest)
    return reply
  }

  private search(store: IndexStore, id: number, query: string): void {
    try {
      const results = store.search(Array.from(query).slice(0, QUERY_LENGTH).join(''))
      this.deps.send({ kind: 'results', id, results })
    } catch (error) {
      this.deps.send({ kind: 'search-failed', id })
      if (isDamaged(error)) this.storeFailed(error)
    }
  }

  /** Always later, so that a store found broken by it is not replaced in the middle of a step. */
  private changed(): void {
    const wait = Math.max(0, this.statusAt + STATUS_SPACING - performance.now())
    this.statusTimer ??= setTimeout(() => this.sendStatus(), wait)
  }

  private sendStatus(): void {
    this.statusTimer = undefined
    if (!this.open) return
    try {
      const { store, crawler } = this.open
      const status: FromIndex = { kind: 'status', ...store.counts(), stopped: crawler.stopped }
      this.statusAt = performance.now()
      if (JSON.stringify(status) === this.lastStatus) return
      this.lastStatus = JSON.stringify(status)
      this.deps.send(status)
    } catch (error) {
      this.storeFailed(error)
    }
  }

  /** Replaces a damaged index. After other trouble, such as a full disk, the file stays. */
  private storeFailed(error: unknown): void {
    const now = performance.now()
    if (!isDamaged(error) || now - this.rebuiltAt < REBUILD_AGAIN) return this.deps.exit(1)
    this.rebuiltAt = now
    try {
      this.close()
      removeFiles(this.deps.file)
      this.open = this.openIndex()
      // One request at a time, but a crawler knows only of its own.
      this.crawlerWaits = true
      void this.turn.then(() => {
        this.crawlerWaits = false
        this.open?.crawler.configure(this.config)
      })
      this.changed()
    } catch {
      this.deps.exit(1)
    }
  }

  private close(): void {
    this.open?.store.close()
    this.open = null
  }

  private delete(): void {
    try {
      this.close()
      removeFiles(this.deps.file)
    } catch {
      return this.deps.exit(1)
    }
    this.deps.exit(0)
  }
}
