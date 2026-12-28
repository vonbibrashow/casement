import type { IndexSpeed, StopReason } from '@shared/types'
import type { SourceResult } from '../types'

// What the main process and the index process tell each other.

export type ToIndex =
  | { kind: 'configure'; run: boolean; perDay: IndexSpeed }
  | { kind: 'search'; id: number; query: string }
  /** Answered by exiting: with 0 once the files are gone. That cannot get lost on the way out. */
  | { kind: 'delete' }

export interface IndexCounts {
  feeds: number
  visited: number
  posts: number
  bytes: number
}

export type FromIndex =
  | ({ kind: 'status'; stopped: StopReason | null } & IndexCounts)
  | { kind: 'results'; id: number; results: SourceResult[] }
  /** Without the reason, which could hold the search. */
  | { kind: 'search-failed'; id: number }
