export interface SourceResult {
  url: string
  /** Plain text, like the snippet: whoever shows it must escape it. */
  title: string
  snippet: string
  /** What to judge the match by when it is more than the snippet. Never shown. */
  fullText?: string
  /** 'discussion' means it has replies. */
  kind: 'discussion' | 'link' | 'personal'
  /** Epoch ms. */
  date: number | null
  /** Shown under the result, e.g. ['Asked 2017', '2 answers']. */
  facts: string[]
  /** Names and links the source. */
  credit: { text: string; url: string }
  /** How many results this result's site may have on one page. */
  siteLimit: 2 | 5
}

export interface SitePrefs {
  boosted: string[]
  blocked: string[]
}

export interface RankedResult extends SourceResult {
  site: string
  boosted: boolean
}
