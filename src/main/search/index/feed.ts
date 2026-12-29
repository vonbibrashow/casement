import { isIP } from 'node:net'
import sax from 'sax'
import { escapeHtml, toPlainText } from '../text'
import { publicAddressCheck } from './fetchFeed'

export interface Post {
  url: string
  title: string
  text: string
  date: number | null // epoch ms
}

const TEXT_LENGTH = 1500
const TITLE_LENGTH = 300
// HTML past this is not read: the text kept needs far less, and one field can be 5 MB.
const HTML_LENGTH = 100_000
const LINK_LENGTH = 2000
const EACH_END = 10
const DAY_MS = 24 * 60 * 60 * 1000
const EARLIEST = Date.UTC(1990, 0, 1)
// Names that lead to the reader's own computer or network, with the final dot a name may have.
const LOCAL_NAME = /(?:^|\.)(?:localhost|local|internal)\.?$/
const ROOTS = new Set(['rss', 'feed', 'rdf:rdf'])
const BYTE_ORDER_MARKS: [string, number[]][] = [
  ['utf-8', [0xef, 0xbb, 0xbf]],
  ['utf-16le', [0xff, 0xfe]],
  ['utf-16be', [0xfe, 0xff]]
]

/** The text of each element directly inside one item or entry. */
type Fields = Map<string, string>

function decode(body: Uint8Array, contentType: string): string {
  const declared = new TextDecoder('latin1').decode(body.subarray(0, 200))
  const name =
    BYTE_ORDER_MARKS.find(([, mark]) => mark.every((byte, i) => body[i] === byte))?.[0] ??
    /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType)?.[1] ??
    /^[^>]*?\bencoding\s*=\s*["']([\w.:-]+)/i.exec(declared)?.[1]
  try {
    return new TextDecoder(name).decode(body)
  } catch {
    return new TextDecoder().decode(body)
  }
}

// XHTML elements may carry a prefix, which would hide that <x:em> is inline.
const bare = (name: string): string => name.slice(name.indexOf(':') + 1)

function entries(xml: string): Fields[] {
  const parser = sax.parser(false, { lowercase: true })
  const found: Fields[] = []
  let root = ''
  let depth = 0
  let entry: { depth: number; fields: Fields } | null = null
  let field: { name: string; depth: number; value: string; literal: boolean } | null = null

  const add = (name: string, value: string) => {
    // SQLite gives text back only up to the first NUL.
    if (!entry!.fields.get(name)) entry!.fields.set(name, value.replaceAll('\0', ''))
  }

  // An error left set would make any later write throw.
  parser.onerror = () => {
    parser.error = null as unknown as Error
    parser.resume()
  }
  parser.onopentag = (tag) => {
    const { name } = tag
    const attributes = tag.attributes as Record<string, string>
    depth++
    root ||= name
    if (field) field.value += `<${bare(name)}>`
    else if (!entry) {
      if (ROOTS.has(root) && (name === 'item' || name === 'entry')) entry = { depth, fields: new Map() }
    } else if (depth !== entry.depth + 1) return
    else if (name === 'link' && root === 'feed') {
      if ((attributes.rel ?? 'alternate') === 'alternate') add(name, attributes.href ?? '')
    } else if (name !== 'guid' || attributes.ispermalink?.toLowerCase() !== 'false') {
      const type = attributes.type?.toLowerCase()
      // An Atom title is meant as written unless it says it is HTML.
      const plainTitle =
        root === 'feed' && name === 'title' && type !== 'html' && type !== 'text/html'
      field = { name, depth, value: '', literal: plainTitle || type === 'xhtml' }
    }
  }
  // Literal text (XHTML, plain Atom titles) is what the reader sees, so it is escaped to get
  // through toPlainText unharmed. Other text is HTML, or a title that may be.
  parser.ontext = parser.oncdata = (text) => {
    if (field) field.value += field.literal ? escapeHtml(text) : text
  }
  parser.onclosetag = (name) => {
    if (field && depth === field.depth) {
      add(field.name, field.value)
      field = null
    } else if (field) field.value += `</${bare(name)}>`
    else if (entry && depth === entry.depth) {
      found.push(entry.fields)
      entry = null
    }
    depth--
  }
  // Not closed afterwards: an entry cut off halfway is left out.
  parser.write(xml)
  return found
}

function webAddress(
  address: string,
  base: string,
  isPublic: (ip: string) => boolean
): string | null {
  if (!address) return null
  let url: URL
  try {
    url = new URL(address, base)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host) ? !isPublic(host) : LOCAL_NAME.test(host)) return null
  return url.href.length <= LINK_LENGTH ? url.href : null
}

/** Null for a date that is missing, a placeholder such as the year 1, or still to come. */
function readDate(text: string, now: number): number | null {
  const date = Date.parse(text)
  if (!(date >= EARLIEST && date <= now + DAY_MS)) return null
  // Date.parse makes 2001 of "0001" and of "soon 1", so the year has to be in the text. It can be
  // the one before or after, in the time zone of the text.
  const numbers: string[] = text.match(/\d+/g) ?? []
  const years = [date - DAY_MS, date + DAY_MS].map((time) => new Date(time).getUTCFullYear())
  if (years.some((year) => numbers.includes(String(year)))) return date
  // The first RSS rules had years of two digits: "02 Jan 06".
  return /^(?:[a-z]+, *)?\d{1,2}[ -][a-z]{3}[ -]\d{2}(?!\d)/i.test(text) ? date : null
}

// By code points, so a cut never leaves half of an emoji behind.
const cut = (text: string, length: number): string => Array.from(text).slice(0, length).join('')

function post(
  fields: Fields,
  feedUrl: string,
  now: number,
  isPublic: (ip: string) => boolean
): Post[] {
  const raw = (name: string): string => fields.get(name)?.trim() ?? ''
  const plain = (name: string): string => {
    const html = raw(name)
    if (html.length <= HTML_LENGTH) return toPlainText(html)
    // A tag cut in half would show as text.
    return toPlainText(html.slice(0, HTML_LENGTH).replace(/<[^<>]*$/, ''))
  }

  const guid = /^https?:\/\//i.test(raw('guid')) ? raw('guid') : ''
  const url = webAddress(raw('link') || guid, feedUrl, isPublic)
  const title = cut(plain('title'), TITLE_LENGTH)
  if (!url || !title) return []
  const text =
    plain('content:encoded') || plain('content') || plain('summary') || plain('description')
  const date = raw('published') || raw('pubdate') || raw('dc:date') || raw('updated')
  return [{ url, title, text: cut(text, TEXT_LENGTH), date: readDate(date, now) }]
}

/** The posts in an RSS or Atom feed, in feed order. feedUrl is where the feed finally came from. */
export function readFeed(
  body: Uint8Array,
  contentType: string,
  feedUrl: string,
  now: number
): Post[] {
  const isPublic = publicAddressCheck()
  return entries(decode(body, contentType)).flatMap((fields) =>
    post(fields, feedUrl, now, isPublic)
  )
}

/** The newest and the oldest posts, each address once. */
export function choosePosts(posts: Post[]): Post[] {
  const unique = [...new Map(posts.map((p) => [p.url, p])).values()]
  if (unique.length <= 2 * EACH_END) return unique
  // An undated post counts as old as the dated one before it; with none before, as newest.
  let age = Number.MAX_SAFE_INTEGER
  const newestFirst = unique
    .map((p) => ({ p, age: (age = p.date ?? age) }))
    .sort((a, b) => b.age - a.age)
    .map(({ p }) => p)
  return [...newestFirst.slice(0, EACH_END), ...newestFirst.slice(-EACH_END)]
}
