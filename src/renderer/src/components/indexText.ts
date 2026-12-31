import type { IndexPause, IndexStatus } from '@shared/types'

// What Settings says about the search index.

const MB = 1024 ** 2

const REASONS: Record<IndexPause, string> = {
  paused: 'Paused. Press Resume to go on.',
  battery: 'Paused on battery. It goes on when the computer is plugged in.',
  proxy: 'Off while Windows uses a proxy.',
  'not-chosen': 'Off because Fanlight is not your search engine. You can choose it above, under Browsing.',
  failed: 'Stopped after repeated problems. Restart Casement to try again.',
  'daily-limit': 'Done for today. It goes on tomorrow.',
  'index-full': 'Stopped: the index has reached its limit of 1 GB. You can still search it.',
  'drive-full': 'Stopped: the drive has under 2 GB free.',
  deleting: 'Deleting the index.',
  offline: 'Waiting for the internet connection.',
  'up-to-date': 'Up to date. Each site is visited again after about a month.',
  'no-list': 'Could not get the list of sites. Casement will try again later.'
}

const number = (value: number): string => value.toLocaleString('en-US')

/** Null before there is a list of sites to count. */
export function indexCounts({ feeds, visited, posts, bytes }: IndexStatus): string | null {
  if (!feeds) return null
  const size = bytes < MB ? 'under 1 MB' : `${number(Math.round(bytes / MB))} MB`
  return `${number(visited)} of ${number(feeds)} sites visited. ${number(posts)} ${posts === 1 ? 'post' : 'posts'}, ${size}.`
}

/** Whether the button is Resume rather than Pause. */
export function offersResume(indexPaused: boolean, status: IndexStatus | null): boolean {
  return indexPaused || status?.pause === 'paused'
}

/** What the index is doing, or why it is not running. */
export function indexState({ feeds, pause }: IndexStatus): string {
  if (pause) return REASONS[pause]
  return feeds ? 'Visiting sites.' : 'Getting the list of sites.'
}
