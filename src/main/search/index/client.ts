import type { IndexPause, IndexSpeed, IndexStatus, StopReason } from '@shared/types'
import type { SourceResult } from '../types'
import type { FromIndex, IndexCounts, ToIndex } from './messages'

/** The part of Electron's UtilityProcess used here. */
export interface IndexProcess {
  postMessage(message: ToIndex): void
  on(event: 'message', listener: (message: FromIndex) => void): unknown
  on(event: 'spawn', listener: () => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
  /** False when there was nothing to end, as while the process is still starting. */
  kill(): boolean
}

export interface IndexClientDeps {
  spawn(): IndexProcess
  now(): number
  /** Whether the index file exists. */
  hasIndex(): boolean
}

interface Waiting {
  resolve(results: SourceResult[]): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

interface Deletion {
  promise: Promise<void>
  resolve(): void
  reject(error: Error): void
  /** Told to index again before the files were gone. */
  startAfter: boolean
  timer: NodeJS.Timeout
}

const SEARCH_LIMIT_MS = 3000
const DELETE_LIMIT_MS = 30_000
const RESTART_AFTER_MS = [1000, 5000, 30_000]
const CRASH_WINDOW_MS = 10 * 60 * 1000
const NOTHING: IndexCounts = { feeds: 0, visited: 0, posts: 0, bytes: 0 }

function end(process: IndexProcess): void {
  if (!process.kill()) process.on('spawn', () => process.kill())
}

/** The main process's side of the index: starts its process when needed, and talks to it. */
export class IndexClient {
  private process: IndexProcess | null = null
  private pause: IndexPause | null = 'not-chosen'
  private perDay: IndexSpeed = 2000
  /** Null until the index has reported some. */
  private counts: IndexCounts | null = null
  private stopped: StopReason | null = null
  private readonly listeners: ((status: IndexStatus) => void)[] = []

  private readonly waiting = new Map<number, Waiting>()
  private lastId = 0
  private deletion: Deletion | null = null

  private crashes: number[] = []
  private restart: NodeJS.Timeout | undefined
  private failed = false
  /** Set once stopped: resolves when the process has gone. */
  private gone: Promise<void> | null = null

  constructor(private readonly deps: IndexClientDeps) {}

  /** `pause` says why no feeds may be visited; null lets them be. */
  configure(pause: IndexPause | null, perDay: IndexSpeed): void {
    this.pause = pause
    this.perDay = perDay
    if (this.deletion) this.deletion.startAfter = pause === null
    else if (this.process) this.sendConfiguration()
    else this.startIfNeeded()
    this.tell()
  }

  /** Rejects when the index does not answer within 3 seconds. */
  search(query: string): Promise<SourceResult[]> {
    if (this.deletion || (!this.process && !this.deps.hasIndex())) return Promise.resolve([])
    this.startIfNeeded()
    const { process } = this
    if (!process) return Promise.reject(new Error('The index is not running'))
    const id = ++this.lastId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        reject(new Error('The index did not answer in time'))
      }, SEARCH_LIMIT_MS)
      this.waiting.set(id, { resolve, reject, timer })
      process.postMessage({ kind: 'search', id, query })
    })
  }

  /** Whether a search is worthwhile: also when an index is there that has not reported yet. */
  mayHavePosts(): boolean {
    return this.counts ? this.counts.posts > 0 : this.deps.hasIndex()
  }

  status(): IndexStatus {
    const pause = this.failed ? 'failed' : (this.pause ?? this.stopped)
    return { ...(this.counts ?? NOTHING), pause: this.deletion ? 'deleting' : pause }
  }

  onStatus(listener: (status: IndexStatus) => void): void {
    this.listeners.push(listener)
  }

  /**
   * Rejects when the files are not gone within 30 seconds. Does not start a new index afterwards,
   * unless told to meanwhile.
   */
  deleteIndex(): Promise<void> {
    if (this.deletion) return this.deletion.promise
    if (this.gone) return Promise.reject(new Error('The app is closing'))
    clearTimeout(this.restart)
    this.restart = undefined
    try {
      this.process ??= this.spawn()
    } catch {
      return Promise.reject(new Error('The index process did not start'))
    }
    const { process } = this
    const timer = setTimeout(() => {
      end(process)
      this.exited(1)
    }, DELETE_LIMIT_MS)
    let settle!: Pick<Deletion, 'resolve' | 'reject'>
    const promise = new Promise<void>((resolve, reject) => (settle = { resolve, reject }))
    this.deletion = { promise, ...settle, startAfter: false, timer }
    process.postMessage({ kind: 'delete' })
    this.tell()
    return promise
  }

  /** For good. Resolves when the process has gone. */
  stop(): Promise<void> {
    if (this.gone) return this.gone
    const { process, deletion } = this
    this.gone = new Promise((resolve) => {
      if (process) process.on('exit', () => resolve())
      else resolve()
    })
    clearTimeout(this.restart)
    clearTimeout(deletion?.timer)
    this.process = null
    this.deletion = null
    if (process) end(process)
    this.failSearches()
    deletion?.reject(new Error('The app is closing'))
    return this.gone
  }

  private tell(): void {
    for (const listener of this.listeners) {
      try {
        listener(this.status())
      } catch {
        console.error('A listener for the index status failed')
      }
    }
  }

  private startIfNeeded(): void {
    if (this.process || this.restart || this.failed || this.gone) return
    // Without an index and without leave to fill one, there is nothing to do.
    if (this.pause !== null && !this.deps.hasIndex()) return
    try {
      this.process = this.spawn()
    } catch {
      return this.crashed()
    }
    this.sendConfiguration()
  }

  private spawn(): IndexProcess {
    const started = this.deps.spawn()
    started.on('message', (message) => {
      if (this.process === started) this.receive(message)
    })
    started.on('exit', (code) => {
      if (this.process === started) this.exited(code)
    })
    return started
  }

  private sendConfiguration(): void {
    this.process?.postMessage({ kind: 'configure', run: this.pause === null, perDay: this.perDay })
  }

  private receive(message: FromIndex): void {
    if (message.kind === 'status') {
      const { feeds, visited, posts, bytes, stopped } = message
      this.counts = { feeds, visited, posts, bytes }
      this.stopped = stopped
      return this.tell()
    }
    const search = this.waiting.get(message.id)
    if (!search) return
    this.waiting.delete(message.id)
    clearTimeout(search.timer)
    if (message.kind === 'results') search.resolve(message.results)
    else search.reject(new Error('The index could not be searched'))
  }

  private failSearches(): void {
    for (const { reject, timer } of this.waiting.values()) {
      clearTimeout(timer)
      reject(new Error('The index process ended'))
    }
    this.waiting.clear()
  }

  private exited(code: number): void {
    const { deletion } = this
    clearTimeout(deletion?.timer)
    this.process = null
    this.deletion = null
    this.stopped = null
    this.failSearches()
    if (!deletion) {
      this.crashed()
      return this.tell()
    }
    if (code === 0 || !this.deps.hasIndex()) this.counts = null
    if (code === 0) deletion.resolve()
    else deletion.reject(new Error('The index files could not be deleted'))
    if (deletion.startAfter) this.startIfNeeded()
    this.tell()
  }

  private crashed(): void {
    const now = this.deps.now()
    this.crashes = [...this.crashes.filter((at) => now - at < CRASH_WINDOW_MS), now]
    const wait = RESTART_AFTER_MS[this.crashes.length - 1]
    if (wait === undefined) {
      this.failed = true
      return
    }
    this.restart = setTimeout(() => {
      this.restart = undefined
      this.startIfNeeded()
      this.tell()
    }, wait)
  }
}
