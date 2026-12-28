import { describe, expect, it } from 'vitest'
import { choosePosts, readFeed, type Post } from './feed'

const NOW = Date.UTC(2026, 0, 10)
const FEED = 'https://a.example/feed.xml'
const MAY = Date.UTC(2025, 4, 1, 12)

const read = (xml: string, contentType = 'application/xml'): Post[] =>
  readFeed(new TextEncoder().encode(xml), contentType, FEED, NOW)

const rss = (items: string): string =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>Blog</title><link>https://a.example/</link>${items}</channel></rss>`

const item = (inner: string): string => rss(`<item>${inner}</item>`)

const atom = (entry: string): string =>
  `<feed xmlns="http://www.w3.org/2005/Atom"><title>Blog</title><link href="https://a.example/"/><entry>${entry}</entry></feed>`

const LINK = '<link>https://a.example/1</link>'

describe('readFeed', () => {
  it('reads RSS 2.0', () => {
    const xml = item(
      `<title>Fish &amp;amp; chips</title>${LINK}<description>&lt;p&gt;Fry &lt;b&gt;them&lt;/b&gt;&lt;/p&gt;&lt;p&gt;1 &amp;lt; 2&lt;/p&gt;</description><pubDate>Thu, 01 May 2025 12:00:00 GMT</pubDate>`
    )
    expect(read(xml)).toEqual([
      { url: 'https://a.example/1', title: 'Fish & chips', text: 'Fry them 1 < 2', date: MAY }
    ])
  })

  it('reads Atom, taking the alternate link', () => {
    const xml = atom(
      `<title type="html">Fish &amp;amp; chips</title>
       <link rel="self" href="https://a.example/self"/>
       <link rel="enclosure" href="https://a.example/a.mp3"/>
       <link rel="alternate" href="https://a.example/1"/>
       <author><name>Bo</name></author>
       <source><title>Elsewhere</title><updated>2001-01-01T00:00:00Z</updated></source>
       <summary type="html">&lt;p&gt;Fry them&lt;/p&gt;</summary>
       <updated>2025-05-01T12:00:00Z</updated>`
    )
    expect(read(xml)).toEqual([
      { url: 'https://a.example/1', title: 'Fish & chips', text: 'Fry them', date: MAY }
    ])
    expect(read(atom('<link href="https://a.example/2"/>'))[0].url).toBe('https://a.example/2')
    expect(read(atom('<link rel="self" href="https://a.example/self"/>'))).toEqual([])
  })

  it('reads RSS 1.0', () => {
    const xml = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <channel rdf:about="https://a.example/"><title>Blog</title></channel>
      <item rdf:about="https://a.example/1"><title>Chips</title>${LINK}<description>Fry them</description><dc:date>2025-05-01T12:00:00Z</dc:date></item>
    </rdf:RDF>`
    expect(read(xml)).toEqual([
      { url: 'https://a.example/1', title: 'Chips', text: 'Fry them', date: MAY }
    ])
  })

  it('collects the text of XHTML content', () => {
    const xml = atom(
      `<link href="/1"/><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Fry <em>th</em>em</p><p>a &lt;br&gt; tag &amp;amp; more</p><script>go()</script><style>p{}</style><br/></div></content>`
    )
    expect(read(xml)[0].text).toBe('Fry them a <br> tag &amp; more')
  })

  it('prefers the full text to a summary', () => {
    const encoded = '<content:encoded><![CDATA[<p>All of it</p>]]></content:encoded>'
    expect(read(item(`${LINK}<description>Part</description>${encoded}`))[0].text).toBe('All of it')
    const content = '<link href="/1"/><summary>Part</summary><content type="html">All of it</content>'
    expect(read(atom(content))[0].text).toBe('All of it')
    const empty = '<link href="/1"/><content src="/x"/><summary>Part</summary>'
    expect(read(atom(empty))[0].text).toBe('Part')
  })

  it('cuts the text at 1,500 characters without splitting an emoji', () => {
    const long = 'a'.repeat(1499) + '😀😀'
    const [post] = read(item(`${LINK}<description>${long}</description>`))
    expect(post.text).toBe('a'.repeat(1499) + '😀')
  })

  it('takes the publishing date over the update date', () => {
    const xml = atom(
      '<link href="/1"/><updated>2025-09-09T00:00:00Z</updated><published>2025-05-01T12:00:00Z</published>'
    )
    expect(read(xml)[0].date).toBe(MAY)
  })

  it.each([
    ['', null],
    ['<pubDate>soon</pubDate>', null],
    ['<pubDate>Mon, 12 Jan 2026 00:00:00 GMT</pubDate>', null],
    ['<pubDate>Sat, 10 Jan 2026 23:00:00 GMT</pubDate>', Date.UTC(2026, 0, 10, 23)]
  ])('dates %j as %j', (date, expected) => {
    expect(read(item(LINK + date))[0].date).toBe(expected)
  })

  it('resolves a relative link against the feed', () => {
    expect(read(item('<link> /posts/1 </link>'))[0].url).toBe('https://a.example/posts/1')
    expect(read(atom('<link href="/posts/1"/>'))[0].url).toBe('https://a.example/posts/1')
  })

  it.each([
    '<link>gopher://a.example/1</link>',
    '<link>javascript:alert(1)</link>',
    '<link></link>',
    '<title>No link</title>',
    '<guid isPermaLink="false">https://a.example/1</guid>',
    '<guid>tag:a.example,2025:1</guid>',
    '<guid>/posts/1</guid>'
  ])('drops a post with %s', (inner) => {
    expect(read(item(inner))).toEqual([])
  })

  it('takes an http guid when there is no link', () => {
    for (const guid of ['<guid>https://a.example/g</guid>', '<guid isPermaLink="true">https://a.example/g</guid>']) {
      expect(read(item(guid))[0].url).toBe('https://a.example/g')
    }
    expect(read(item(`<guid>https://a.example/g</guid>${LINK}`))[0].url).toBe('https://a.example/1')
  })

  it.each([
    ['text/xml; charset=ISO-8859-1', ''],
    ['text/xml; charset="iso-8859-1"', ''],
    ['text/xml', '<?xml version="1.0" encoding="ISO-8859-1"?>']
  ])('reads Latin-1 named by %s %s', (contentType, declaration) => {
    const xml = `${declaration}<rss><channel><item><title>Café</title>${LINK}</item></channel></rss>`
    const body = Buffer.from(xml, 'latin1')
    expect(readFeed(body, contentType, FEED, NOW)[0].title).toBe('Café')
  })

  it('falls back to UTF-8 for an unknown encoding', () => {
    expect(read(item(`<title>Café</title>${LINK}`), 'text/xml; charset=nonsense')[0].title).toBe('Café')
  })

  it('keeps the posts before a cut', () => {
    const whole = rss(
      `<item>${LINK}</item><item><link>https://a.example/2</link></item><item><link>https://a.example/3</link></item>`
    )
    const cut = whole.slice(0, whole.indexOf('/3</link>'))
    expect(read(cut).map((post) => post.url)).toEqual(['https://a.example/1', 'https://a.example/2'])
  })

  it.each([
    '',
    'not a feed',
    '<!DOCTYPE html><html><body><entry><link href="/1"/></entry><item><link>/2</link></item></body></html>'
  ])('finds nothing in %j', (body) => {
    expect(read(body, 'text/html')).toEqual([])
  })

  it('does not expand a custom entity', () => {
    const xml = `<!DOCTYPE rss [<!ENTITY lol "haha">]>${item(`${LINK}<description>&lol;</description>`)}`
    expect(read(xml)[0].text).toBe('&lol;')
  })
})

describe('choosePosts', () => {
  const post = (n: number, date: number | null = n): Post => ({
    url: `https://a.example/${n}`,
    title: `${n}`,
    text: '',
    date
  })
  const numbers = (posts: Post[]): number[] => posts.map((p) => Number(p.title)).sort((a, b) => a - b)
  const range = (from: number, to: number): number[] =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i)

  it('keeps 20 or fewer', () => {
    const posts = range(1, 20).map((n) => post(n))
    expect(numbers(choosePosts(posts))).toEqual(range(1, 20))
  })

  it('takes the 10 newest and the 10 oldest of 30', () => {
    // Shuffled, so the order of the feed cannot stand in for the dates.
    const posts = range(0, 29).map((i) => post(((i * 7) % 30) + 1))
    expect(numbers(choosePosts(posts))).toEqual([...range(1, 10), ...range(21, 30)])
  })

  it('counts one address once', () => {
    const posts = [...range(1, 20).map((n) => post(n)), post(20), post(21)]
    expect(numbers(choosePosts(posts))).toEqual([...range(1, 10), ...range(12, 21)])
    expect(choosePosts([post(1), post(1)])).toHaveLength(1)
  })

  it('takes undated posts to be in feed order, newest first', () => {
    const posts = range(1, 30).map((n) => post(n, null))
    expect(numbers(choosePosts(posts))).toEqual([...range(1, 10), ...range(21, 30)])
  })

  it('keeps an undated post beside the dated one before it', () => {
    const posts = range(1, 30).map((n) => post(n, n % 2 ? 100 - n : null))
    expect(numbers(choosePosts(posts))).toEqual([...range(1, 10), ...range(21, 30)])
  })
})
