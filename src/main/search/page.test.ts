import { describe, expect, it } from 'vitest'
import { PAGE_HEADERS, renderPage, type PageModel } from './page'
import type { RankedResult } from './types'

const result = (over: Partial<RankedResult> = {}): RankedResult => ({
  url: 'https://example.com/bread',
  title: 'Why bread rises',
  snippet: 'Yeast makes gas.',
  kind: 'link',
  date: null,
  facts: ['Shared 2019', '3 comments'],
  credit: { text: 'Hacker News', url: 'https://news.ycombinator.com/item?id=1' },
  siteLimit: 2,
  site: 'example.com',
  boosted: false,
  ...over
})

const page = (over: Partial<PageModel> = {}): string =>
  renderPage({
    query: 'bread',
    results: [result()],
    answers: 'all',
    notes: [],
    code: 'c0de',
    notice: null,
    indexLine: null,
    ...over
  })

/** Where each piece first appears, so tests can say what comes before what. */
const positions = (html: string, pieces: string[]): number[] =>
  pieces.map((piece) => {
    const at = html.indexOf(piece)
    expect(at, piece).toBeGreaterThanOrEqual(0)
    return at
  })

const inOrder = (html: string, pieces: string[]): void => {
  const found = positions(html, pieces)
  expect(found).toEqual([...found].sort((a, b) => a - b))
}

const HOSTILE = `<script>"'&`
const ESCAPED = '&lt;script&gt;&quot;&#39;&amp;'

describe('renderPage', () => {
  it('escapes everything that came from outside', () => {
    const html = page({
      query: `q ${HOSTILE}`,
      results: [
        result({
          title: `t ${HOSTILE}`,
          snippet: `s ${HOSTILE}`,
          facts: [`f ${HOSTILE}`],
          credit: { text: `c ${HOSTILE}`, url: `https://example.com/?${HOSTILE}` },
          url: `https://example.com/?${HOSTILE}`,
          site: `h ${HOSTILE}`
        })
      ],
      notes: [`n ${HOSTILE}`],
      code: `k ${HOSTILE}`,
      notice: { text: `b ${HOSTILE}`, undoSite: `u ${HOSTILE}` }
    })

    for (const mark of ['q', 't', 's', 'f', 'c', 'h', 'n', 'k', 'b', 'u']) {
      expect(html).toContain(`${mark} ${ESCAPED}`)
    }
    expect(html).toContain(`href="https://example.com/?${ESCAPED}"`)
    expect(html).not.toContain('<script')
  })

  it('escapes an entity once, so it shows as it was written', () => {
    const html = page({ results: [result({ title: 'Use &amp; here' })] })

    expect(html).toContain('Use &amp;amp; here')
    expect(html).not.toContain('&amp;amp;amp;')
  })

  it('shows the parts of a result in order', () => {
    const html = page({ results: [result({ boosted: true })] })

    expect(html).toMatch(/<a [^>]*href="https:\/\/example\.com\/bread"[^>]*>Why bread rises<\/a>/)
    inOrder(html, [
      '>Why bread rises<',
      '>example.com<',
      'Yeast makes gas.',
      'Shared 2019',
      '3 comments',
      'You boosted this',
      '>Hacker News</a>',
      'value="clear"',
      'value="block"'
    ])
  })

  it('puts the facts, the boost and the credit on one line, before the buttons', () => {
    const html = page({ results: [result({ boosted: true })] })
    const line =
      'Shared 2019 · 3 comments · You boosted this · <a href="https://news.ycombinator.com/item?id=1">Hacker News</a></p>'

    inOrder(html, [line, '<button name="action"'])
  })

  it('has no stray separator when a result has no facts', () => {
    const html = page({ results: [result({ facts: [] })] })

    expect(html).toContain('><a href="https://news.ycombinator.com/item?id=1">Hacker News</a></p>')
  })

  it('offers Boost and Block for the site of each result', () => {
    const html = page()

    expect(html).toMatch(/<form method="post" action="casement:\/\/search\/rate"/)
    expect(html).toContain('name="code" value="c0de"')
    expect(html).toContain('name="site" value="example.com"')
    expect(html).toMatch(/value="boost" aria-label="Boost example\.com">Boost</)
    expect(html).toMatch(/value="block" aria-label="Block example\.com">Block</)
    expect(html).not.toContain('You boosted this')
  })

  it('offers to remove the boost of a boosted site', () => {
    const html = page({ results: [result({ boosted: true })] })

    expect(html).toMatch(/value="clear" aria-label="Remove boost for example\.com">Remove boost</)
    expect(html).not.toContain('value="boost"')
  })

  it('links the same search at Google', () => {
    const html = page({ query: 'a b & "c"' })

    expect(html).toMatch(
      /href="https:\/\/www\.google\.com\/search\?q=a\+b\+%26\+%22c%22"[^>]*>Search Google instead</
    )
  })

  it('does not throw on half of an emoji', () => {
    expect(() => page({ query: 'bread \ud83c' })).not.toThrow()
  })

  it('says when there are no results, then offers Google', () => {
    const html = page({ query: 'x<', results: [] })

    inOrder(html, ['<p>No results for "x&lt;".</p>', 'Search Google instead'])
  })

  it('claims no more than the sources that answered can tell', () => {
    const notes = ['Hacker News did not respond.']
    const html = page({ query: 'x', results: [], answers: 'some', notes })

    inOrder(html, [
      '<p>No results for "x" from the sources that answered.</p>',
      'Search Google instead',
      'Hacker News did not respond.'
    ])
  })

  it('does not claim there are no results when nothing answered', () => {
    const html = page({ results: [], answers: 'none', notes: ['A source note.'] })

    inOrder(html, ['A source note.', 'Search Google instead'])
    expect(html).not.toContain('No results')
  })

  it('says how to turn a source on when none was asked', () => {
    const html = page({ results: [], answers: 'not asked' })

    inOrder(html, [
      '<p>No sources are switched on. Turn one on in Settings, under Fanlight search.</p>',
      'Search Google instead'
    ])
    expect(html).not.toContain('No results')
  })

  it('shows results without buttons when it has no code', () => {
    const html = page({ code: null, results: [result({ boosted: true })] })

    inOrder(html, ['>Why bread rises<', 'You boosted this', '>Hacker News</a></p>'])
    expect(html).not.toContain('method="post"')
    expect(html).not.toContain('name="action"')
  })

  it('puts a block notice above the results and notes below them', () => {
    const html = page({
      notes: ['A source note.'],
      notice: { text: 'Blocked other.example.', undoSite: 'other.example' }
    })

    inOrder(html, ['Blocked other.example.', '>Why bread rises<', 'A source note.'])
    expect(html).toMatch(/value="clear" aria-label="Undo blocking other\.example">Undo</)
    expect(html).toContain('name="site" value="other.example"')
  })

  it('never holds the text a match was judged by', () => {
    const personal = result({ kind: 'personal', fullText: 'All of the post.' })

    expect(page({ results: [personal] })).not.toContain('All of the post.')
  })

  it.each([
    ['results', {}],
    ['no results', { results: [] }],
    ['no answers', { results: [], answers: 'none' as const }]
  ])('ends with how much of the index is built when there are %s', (_name, over) => {
    const html = page({ notes: ['A source note.'], indexLine: 'Index: 12% <built>', ...over })

    inOrder(html, ['Search Google instead', '<p class="quiet">Index: 12% &lt;built&gt;</p>'])
    inOrder(html, ['A source note.', 'Index: 12%'])
  })

  it('shows only the focused search box for an empty query', () => {
    const html = page({ query: '', results: [], indexLine: 'Index: 12% built' })

    expect(html).not.toContain('Index:')

    expect(html).toMatch(/<form[^>]*method="get" action="casement:\/\/search\/"/)
    expect(html).toMatch(/<input[^>]*name="q"[^>]*value=""[^>]*autofocus/)
    expect(html).not.toContain('No results')
    expect(html).not.toContain('Google')
    expect(html).not.toContain('method="post"')
  })

  it('leaves the focus alone once there is a search, and keeps it in the box', () => {
    const html = page()

    expect(html).toMatch(/<input[^>]*name="q"[^>]*value="bread"/)
    expect(html).not.toContain('autofocus')
  })

  const DOWNLOAD =
    '<a href="https://github.com/vonbibrashow/casement/releases/latest">Get the Fanlight browser</a>'
  const HOME_LINK = '<a href="casement://search/" aria-label="Fanlight home"><svg'

  it('shows the name, the search box, any message and the browser link on the homepage, in that order', () => {
    const html = page({ query: '', results: [], notes: ['A note.'] })
    inOrder(html, ['</svg>Fanlight</h1>', 'name="q"', '<p>A note.</p>', DOWNLOAD])
    expect(html).not.toContain(HOME_LINK)
  })

  it('leads from a results page to the homepage, without the browser link', () => {
    const html = page()
    inOrder(html, [HOME_LINK, 'name="q"', 'Why bread rises'])
    expect(html).not.toContain(DOWNLOAD)
    expect(html).not.toContain('<h1>')
  })

  it('loads no image, which its own rules would block', () => {
    for (const html of [page(), page({ query: '', results: [] })]) {
      expect(html).not.toMatch(/<img|<image|url\(/)
    }
  })

  it('titles the page after the search', () => {
    expect(page({ query: 'a<b' })).toContain('<title>a&lt;b - Fanlight</title>')
    expect(page({ query: '', results: [] })).toContain('<title>Fanlight</title>')
    expect(page()).toContain('<html lang="en">')
  })

  it('is sent with headers that allow no scripts, caching, referrer or framing', () => {
    expect(PAGE_HEADERS).toEqual({
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'content-security-policy':
        "default-src 'none'; style-src 'unsafe-inline'; form-action casement:; frame-ancestors 'none'; base-uri 'none'"
    })
  })
})
