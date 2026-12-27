/**
 * Which sites and panel sessions a cleanup covers. Kept free of electron imports
 * so it can be tested in plain Node.
 */

import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { PrivacyRules } from '@shared/types'
import { hostOf, shouldForget } from './rules'

/** A URL's origin, or null unless it is a web address. */
export function webOrigin(url: string): string | null {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : null
  } catch {
    return null
  }
}

// Sites seen this run, including embedded frames, which history never records.
// Held in memory only: writing them down would be a second history to forget.
const visited = new Set<string>()

export function noteVisitedOrigin(url: string): void {
  const origin = webOrigin(url)
  if (origin) visited.add(origin)
}

export function visitedOrigins(): string[] {
  return [...visited]
}

/**
 * Every origin whose storage should be cleared. Storage is kept per origin, so
 * each matching site needs both schemes, with and without "www.", as well as
 * whatever ports were actually seen.
 *
 * Only well-formed origins are returned: one Chromium cannot read would clear
 * the whole session instead of one site.
 */
export function originsToForget(seenUrls: string[], cookieHosts: string[], rules: PrivacyRules): string[] {
  const out = new Set<string>()
  const hosts = new Set<string>()

  for (const url of seenUrls) {
    const origin = webOrigin(url)
    if (!origin || !shouldForget(hostOf(origin), rules)) continue
    out.add(origin)
    hosts.add(hostOf(origin))
  }
  // Cookies and the rules name sites that may never have been seen as URLs.
  for (const name of [...cookieHosts, ...rules.forgetDomains]) {
    const host = name.trim().toLowerCase().replace(/^\./, '').replace(/^www\./, '')
    if (shouldForget(host, rules)) hosts.add(host)
  }

  for (const host of hosts) {
    for (const scheme of ['https', 'http']) {
      for (const prefix of ['', 'www.']) {
        const origin = webOrigin(`${scheme}://${prefix}${host}`)
        // Rejects entries that are not plain hostnames, such as "site.com/path".
        if (origin && hostOf(origin) === host) out.add(origin)
      }
    }
  }
  return [...out]
}

/**
 * Every panel session on disk. Closed panels leave theirs behind, so the saved
 * workspace alone would miss them.
 */
export async function listPanelPartitions(userData: string): Promise<string[]> {
  try {
    const entries = await readdir(join(userData, 'Partitions'), { withFileTypes: true })
    return entries.filter((e) => e.isDirectory() && e.name.startsWith('panel-')).map((e) => `persist:${e.name}`)
  } catch {
    return [] // no panel has stored anything yet
  }
}
