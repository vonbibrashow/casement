import { readFileSync, statSync } from 'node:fs'
import { writeFileAtomic } from '../atomicWrite'
import { parseBlocklist } from './blocklist'
import type { FetchLike } from './sources'

// The list of AI-generated sites, kept fresh. Free of Electron imports so it can
// be tested in plain Node.

const LIST_URL =
  'https://raw.githubusercontent.com/laylavish/uBlockOrigin-HUGE-AI-Blocklist/main/noai_hosts.txt'
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_AGE_MS = 7 * DAY_MS
const TIME_LIMIT_MS = 60_000
const MAX_BYTES = 5 * 1024 * 1024
/** Fewer than this means an error page or a cut-off file, not the list. */
const MIN_SITES = 500

export interface AiSitesOptions {
  /** The text of the list that comes with the app. */
  shipped: string
  /** Where the newest copy is kept. */
  file: string
  fetch: FetchLike
  now?: () => number
}

function parseWhole(text: string): Set<string> {
  const sites = parseBlocklist(text)
  if (sites.size < MIN_SITES) throw new Error('too few sites')
  return sites
}

function readSaved(file: string): { sites: Set<string>; savedAt: number } | null {
  try {
    const { size, mtimeMs } = statSync(file)
    if (size >= MAX_BYTES) return null
    return { sites: parseWhole(readFileSync(file, 'utf8')), savedAt: mtimeMs }
  } catch {
    return null // none saved yet, or not usable
  }
}

/** Counted while reading: a reply can be endless, and need not say how long it is. */
async function readLimited(response: Response): Promise<string> {
  const chunks: Uint8Array[] = []
  let size = 0
  // Leaving the loop early also cancels the download.
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength
    if (size >= MAX_BYTES) throw new Error('too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function download(fetch: FetchLike): Promise<string> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  // A reply that stalls would otherwise hold up every later refresh. Not left to the
  // abort alone, which a reply already under way need not answer.
  const tooLate = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error('timed out'))
    }, TIME_LIMIT_MS)
  })
  const read = async () => {
    const response = await fetch(LIST_URL, { signal: controller.signal })
    if (!response.ok) throw new Error('request refused')
    return readLimited(response)
  }
  try {
    return await Promise.race([read(), tooLate])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Returns a function that gives the current list at once. Calling it also starts
 * a refresh in the background when the saved copy is old or missing, so someone
 * who never searches never asks for one.
 */
export function createAiSites(options: AiSitesOptions): () => Set<string> {
  const { shipped, file, fetch, now = Date.now } = options
  let current: { sites: Set<string>; savedAt: number } | null = null
  let refreshing = false
  let retryAt = 0

  async function refresh(): Promise<void> {
    const text = await download(fetch)
    const sites = parseWhole(text)
    await writeFileAtomic(file, text)
    current = { sites, savedAt: now() }
  }

  return () => {
    current ??= readSaved(file) ?? { sites: parseBlocklist(shipped), savedAt: -Infinity }
    const age = now() - current.savedAt
    // A copy from the future means the clock was wrong when it was saved.
    const outdated = age > MAX_AGE_MS || age < 0
    if (outdated && !refreshing && now() >= retryAt) {
      refreshing = true
      refresh()
        // Quiet: the old list still works, and the user can do nothing about it.
        .catch(() => {
          retryAt = now() + DAY_MS
        })
        .finally(() => {
          refreshing = false
        })
    }
    return current.sites
  }
}
