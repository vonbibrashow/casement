import { toPlainText, wordsToSend } from './text'
import type { SourceResult } from './types'

export type FetchLike = (url: string, init: { signal: AbortSignal }) => Promise<Response>

export interface SourceChoice {
  hackerNews: boolean
  /** Empty turns Stack Exchange off. */
  stackExchangeSites: string[]
}

export interface SourceOutcome {
  /** How many requests the choice called for. One list comes back for each that was answered. */
  asked: number
  lists: SourceResult[][]
  notes: string[]
}

/** How the note about a silent source ends. */
export const NO_REPLY = ' did not respond.'

const TIME_LIMIT_MS = 3000
const REMEMBERED = 100
const DAY_MS = 24 * 60 * 60 * 1000
const SNIPPET_LENGTH = 300
const HN_HOST = 'news.ycombinator.com'

type SourceName = 'Hacker News' | 'Stack Exchange'

/** Why a request gave no list. It holds no search words, so it is safe to show. */
class Refusal {
  constructor(readonly reason: 'limit' | 'pause' | 'unknown-site') {}
}

type Json = Record<string, unknown>

const object = (value: unknown): Json =>
  typeof value === 'object' && value !== null ? (value as Json) : {}

const string = (value: unknown): string => (typeof value === 'string' ? value : '')

function webUrl(value: unknown): URL | null {
  try {
    const url = new URL(string(value))
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

// By code points, so a cut never leaves half of an emoji behind.
const snippet = (html: unknown): string =>
  Array.from(toPlainText(string(html))).slice(0, SNIPPET_LENGTH).join('')

/** What both sources say about when something was posted and how many replied. */
function activity(verb: string, seconds: unknown, count: unknown, noun: string) {
  // A number too far from 1970 is not a date, and would print as "NaN".
  const ms = typeof seconds === 'number' ? new Date(seconds * 1000).getTime() : NaN
  const date = Number.isNaN(ms) ? null : ms
  const replies = typeof count === 'number' && count > 0 ? count : 0
  const facts: string[] = []
  if (date !== null) facts.push(`${verb} ${new Date(date).getUTCFullYear()}`)
  if (replies) facts.push(`${replies} ${noun}${replies === 1 ? '' : 's'}`)
  const kind: SourceResult['kind'] = replies ? 'discussion' : 'link'
  return { date, facts, kind }
}

function story(value: unknown): SourceResult | null {
  const hit = object(value)
  // Hacker News titles are already plain text: unescaping one would eat markup it talks about.
  const title = string(hit.title).replace(/\s+/g, ' ').trim()
  const id = string(hit.objectID)
  if (!title || !id) return null
  const item = `https://${HN_HOST}/item?id=${encodeURIComponent(id)}`
  const url = webUrl(hit.url || item)
  if (!url) return null
  return {
    url: url.href,
    title,
    snippet: snippet(hit.story_text),
    ...activity('Shared', hit.created_at_i, hit.num_comments, 'comment'),
    credit: { text: 'Hacker News', url: item },
    siteLimit: url.hostname === HN_HOST ? 5 : 2
  }
}

function question(value: unknown): SourceResult | null {
  const item = object(value)
  const title = toPlainText(string(item.title))
  const url = webUrl(item.link)
  if (!title || !url) return null
  const author = toPlainText(string(object(item.owner).display_name))
  const licence = string(item.content_license)
  const site = author ? `${author} on ${url.hostname}` : url.hostname
  return {
    url: url.href,
    title,
    snippet: snippet(item.body),
    ...activity('Asked', item.creation_date, item.answer_count, 'answer'),
    credit: { text: licence ? `${site}, ${licence}` : site, url: url.href },
    siteLimit: 5
  }
}

function results(list: unknown, read: (value: unknown) => SourceResult | null): SourceResult[] {
  if (!Array.isArray(list)) throw new Error('no results in the reply')
  return list.flatMap((value) => read(value) ?? [])
}

// The time limit covers the body too: a reply can start at once and then stall.
async function getJson(fetch: FetchLike, url: string): Promise<{ ok: boolean; body: Json }> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const tooLate = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new Error('timed out'))
    }, TIME_LIMIT_MS)
  })
  const read = async () => {
    const response = await fetch(url, { signal: controller.signal })
    return { ok: response.ok, body: object(await response.json()) }
  }
  try {
    return await Promise.race([read(), tooLate])
  } finally {
    clearTimeout(timer)
  }
}

export class Sources {
  private readonly memory = new Map<string, SourceResult[]>()
  /** Kept apart, so that a request which may yet fail costs no remembered reply. */
  private readonly underWay = new Map<string, Promise<SourceResult[]>>()
  // Stack Exchange counts requests by network address, so these cover all its sites.
  private usedUpUntil = 0
  private pausedUntil = 0

  constructor(
    private readonly fetch: FetchLike,
    private readonly now: () => number = Date.now
  ) {}

  async search(query: string, choice: SourceChoice): Promise<SourceOutcome> {
    const words = wordsToSend(query)
    if (!words) return { asked: 0, lists: [], notes: [] }
    const key = words.toLowerCase()

    const jobs: { source: SourceName; site?: string; list: Promise<SourceResult[]> }[] = []
    if (choice.hackerNews) {
      const list = this.remember(`hn\n${key}`, () => this.hackerNews(words))
      jobs.push({ source: 'Hacker News', list })
    }
    for (const site of choice.stackExchangeSites) {
      const list = this.remember(`se:${site}\n${key}`, () => this.stackExchange(site, words))
      jobs.push({ source: 'Stack Exchange', site, list })
    }

    const settled = await Promise.allSettled(jobs.map((job) => job.list))
    const lists = settled.flatMap((outcome) =>
      outcome.status === 'fulfilled' ? [outcome.value] : []
    )
    // One silent site is not all of Stack Exchange, so it is named when another answered.
    const siteAnswered = settled.some(
      (outcome, i) => outcome.status === 'fulfilled' && jobs[i].site !== undefined
    )
    const notes = settled.flatMap((outcome, i) => {
      if (outcome.status === 'fulfilled') return []
      const { source, site } = jobs[i]
      const reason = outcome.reason instanceof Refusal ? outcome.reason.reason : null
      if (reason === 'limit') return ["Stack Exchange's daily limit is used up. Try again tomorrow."]
      if (reason === 'pause') return ['Stack Exchange asked for a short pause. Try again in a moment.']
      if (reason === 'unknown-site') return [`Stack Exchange has no site called "${site}".`]
      return [`${site && siteAnswered ? `${source} (${site})` : source}${NO_REPLY}`]
    })
    return { asked: jobs.length, lists, notes: [...new Set(notes)] }
  }

  private remember(key: string, ask: () => Promise<SourceResult[]>): Promise<SourceResult[]> {
    const known = this.memory.get(key)
    if (known) return Promise.resolve(known)
    const sent = this.underWay.get(key)
    if (sent) return sent
    const request = ask()
      .then((list) => {
        this.memory.set(key, list)
        // A Map lists its keys oldest first.
        if (this.memory.size > REMEMBERED) this.memory.delete(this.memory.keys().next().value!)
        return list
      })
      .finally(() => this.underWay.delete(key))
    this.underWay.set(key, request)
    return request
  }

  private async hackerNews(query: string): Promise<SourceResult[]> {
    const params = new URLSearchParams({
      tags: 'story',
      hitsPerPage: '20',
      removeWordsIfNoResults: 'allOptional',
      query
    })
    const { ok, body } = await getJson(this.fetch, `https://hn.algolia.com/api/v1/search?${params}`)
    if (!ok) throw new Error('request refused')
    return results(body.hits, story)
  }

  private async stackExchange(site: string, query: string): Promise<SourceResult[]> {
    if (this.now() < this.usedUpUntil) throw new Refusal('limit')
    if (this.now() < this.pausedUntil) throw new Refusal('pause')
    const params = new URLSearchParams({
      order: 'desc',
      sort: 'relevance',
      pagesize: '20',
      filter: 'withbody',
      site,
      q: query
    })
    const url = `https://api.stackexchange.com/2.3/search/advanced?${params}`
    const { ok, body } = await getJson(this.fetch, url)

    // A good reply can carry these too: it is still shown, and later requests are held back.
    const throttled = body.error_name === 'throttle_violation'
    if (throttled || body.quota_remaining === 0) this.usedUpUntil = this.now() + DAY_MS
    if (typeof body.backoff === 'number') {
      this.pausedUntil = Math.max(this.pausedUntil, this.now() + body.backoff * 1000)
    }

    if (string(body.error_message).startsWith('No site found')) throw new Refusal('unknown-site')
    if (throttled || (!ok && body.quota_remaining === 0)) throw new Refusal('limit')
    if (!ok) {
      if (typeof body.backoff === 'number') throw new Refusal('pause')
      throw new Error('request refused')
    }
    return results(body.items, question)
  }
}
