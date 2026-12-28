import sax from 'sax'
import { escapeHtml, toPlainText } from '../text'

export interface Post {
  url: string
  title: string
  text: string
  date: number | null // epoch ms
}

const TEXT_LENGTH = 1500
const EACH_END = 10
const DAY_MS = 24 * 60 * 60 * 1000
const ROOTS = new Set(['rss', 'feed', 'rdf:rdf'])

/** The text of each element directly inside one item or entry. */
type Fields = Map<string, string>

function decode(body: Uint8Array, contentType: string): string {
  const declared = new TextDecoder('latin1').decode(body.subarray(0, 200))
  const name =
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
  let field: { name: string; depth: number; value: string; xhtml: boolean } | null = null

  const add = (name: string, value: string) => {
    if (!entry!.fields.get(name)) entry!.fields.set(name, value)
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
      field = { name, depth, value: '', xhtml: attributes.type === 'xhtml' }
    }
  }
  // XHTML text is what the reader sees, so it is escaped to get through toPlainText unharmed.
  // Other text is HTML or plain already.
  parser.ontext = parser.oncdata = (text) => {
    if (field) field.value += field.xhtml ? escapeHtml(text) : text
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

function webAddress(address: string, base: string): string | null {
  if (!address) return null
  try {
    const url = new URL(address, base)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

function post(fields: Fields, feedUrl: string, now: number): Post[] {
  const raw = (name: string): string => fields.get(name)?.trim() ?? ''
  const plain = (name: string): string => toPlainText(raw(name))

  const guid = /^https?:\/\//i.test(raw('guid')) ? raw('guid') : ''
  const url = webAddress(raw('link') || guid, feedUrl)
  if (!url) return []
  const text =
    plain('content:encoded') || plain('content') || plain('summary') || plain('description')
  const date = Date.parse(raw('published') || raw('pubdate') || raw('dc:date') || raw('updated'))
  return [
    {
      url,
      title: plain('title'),
      // By code points, so a cut never leaves half of an emoji behind.
      text: Array.from(text).slice(0, TEXT_LENGTH).join(''),
      date: date <= now + DAY_MS ? date : null
    }
  ]
}

/** The posts in an RSS or Atom feed, in feed order. feedUrl is where the feed finally came from. */
export function readFeed(
  body: Uint8Array,
  contentType: string,
  feedUrl: string,
  now: number
): Post[] {
  return entries(decode(body, contentType)).flatMap((fields) => post(fields, feedUrl, now))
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
