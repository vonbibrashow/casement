import { hostOf } from '@shared/host'
import { matchesSite } from './blocklist'
import { mainWords, matchShare } from './text'
import type { RankedResult, SitePrefs, SourceResult } from './types'

export const TUNING = {
  perSource: 20,
  rankOffset: 10,
  minMatch: 0.6,
  titleShare: 0.5, // of the match; the title and text together make up the rest
  beforeAi: Date.UTC(2022, 10, 30), // ChatGPT's release
  old: 1.2,
  discussion: 1.1,
  personal: 1.3,
  boosted: 1.5
}

// "a.com." is the same host as "a.com", and must not slip past a block or a limit.
const withoutFinalDot = (host: string): string => host.replace(/\.+$/, '')

/** What two links to the same page share; null for anything but a web address. */
function pageKey(address: string): string | null {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  // Filtered as text: URLSearchParams would re-encode only the addresses it changed.
  const query = url.search
    .slice(1)
    .split('&')
    .filter((part) => part && !part.startsWith('utm_'))
    .join('&')
  const host = withoutFinalDot(url.hostname).replace(/^www\./, '')
  return `${host}:${url.port}${url.pathname.replace(/\/$/, '')}?${query}`
}

/** How well a result fits the main words, 0 to 1. */
export function matchOf(
  words: string[],
  { title, snippet, fullText = snippet }: Pick<SourceResult, 'title' | 'snippet' | 'fullText'>
): number {
  const inTitle = matchShare(words, title)
  const inAll = matchShare(words, `${title} ${fullText}`)
  return TUNING.titleShare * inTitle + (1 - TUNING.titleShare) * inAll
}

export function rank(
  query: string,
  lists: SourceResult[][],
  prefs: SitePrefs,
  aiSites: Set<string>
): RankedResult[] {
  const words = mainWords(query)
  // best is the highest score of one copy, score the total over all copies.
  const pages = new Map<string, { result: RankedResult; best: number; score: number }>()

  for (const list of lists) {
    list.slice(0, TUNING.perSource).forEach((source, index) => {
      const key = pageKey(source.url)
      if (key === null) return
      const site = withoutFinalDot(hostOf(source.url))
      const boosted = matchesSite(site, prefs.boosted)
      if (matchesSite(site, prefs.blocked)) return
      if (!boosted && matchesSite(site, aiSites)) return
      const share = matchOf(words, source)
      if (share < TUNING.minMatch) return

      let score = share / (TUNING.rankOffset + index + 1)
      if (source.date !== null && source.date < TUNING.beforeAi) score *= TUNING.old
      if (source.kind === 'discussion') score *= TUNING.discussion
      if (source.kind === 'personal') score *= TUNING.personal
      if (boosted) score *= TUNING.boosted

      const result = { ...source, site, boosted }
      const page = pages.get(key)
      if (!page) {
        pages.set(key, { result, best: score, score })
        return
      }
      page.score += score
      if (score > page.best) {
        page.best = score
        page.result = result
      }
    })
  }

  // The sort is stable, so equal scores stay in the order the lists were given.
  const perSite = new Map<string, number>()
  return [...pages.values()]
    .sort((a, b) => b.score - a.score)
    .map((page) => page.result)
    .filter((result) => {
      const shown = perSite.get(result.site) ?? 0
      if (shown >= result.siteLimit) return false
      perSite.set(result.site, shown + 1)
      return true
    })
}
