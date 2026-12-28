import { describe, expect, it, vi } from 'vitest'
import type { IndexStatus } from '@shared/types'
import { PAGE_HEADERS } from './page'
import { createSearchHandler, type SearchDeps } from './service'
import type { SourceChoice } from './sources'
import type { SitePrefs, SourceResult } from './types'

const CHOICE: SourceChoice = { hackerNews: true, stackExchangeSites: [] }
const OUT_OF_DATE = 'This page is out of date. Please search again.'
const FAILED = 'Something went wrong with this search.'
const SHARED = 'Boost and Block are off while this panel is shared with control.'

const result = (site: string): SourceResult => ({
  url: `https://${site}/bread`,
  title: 'Bread',
  snippet: 'With butter',
  kind: 'link',
  date: null,
  facts: [],
  credit: { text: 'Source', url: 'https://source.example/' },
  siteLimit: 2
})

function setup(found = ['one.example', 'two.example']) {
  let prefs: SitePrefs = { boosted: [], blocked: [] }
  const search = vi.fn<SearchDeps['sources']['search']>(async () => ({
    asked: 1,
    lists: [found.map(result)],
    notes: []
  }))
  const status: IndexStatus = { feeds: 0, visited: 0, posts: 0, bytes: 0, pause: null }
  const mayHavePosts = vi.fn(() => false)
  const searchIndex = vi.fn<SearchDeps['index']['search']>(async () => [])
  const setPrefs = vi.fn((next: SitePrefs) => {
    prefs = next
  })
  const deps: SearchDeps = {
    sources: { search },
    index: { search: searchIndex, status: () => status, mayHavePosts },
    choice: () => CHOICE,
    prefs: () => prefs,
    setPrefs,
    aiSites: () => new Set()
  }
  const panel = { mayRate: true }
  const handler = createSearchHandler(deps)
  const handle = (request: Request) => handler(request, () => panel.mayRate)

  const get = (url = 'casement://search/?q=bread') => handle(new Request(url))
  const html = async (url?: string) => (await get(url)).text()
  const rate = (fields: Record<string, string>) =>
    handle(
      new Request('casement://search/rate', { method: 'POST', body: new URLSearchParams(fields) })
    )
  const code = async (url?: string) => /name="code" value="([0-9a-f]+)"/.exec(await html(url))![1]

  return {
    deps,
    panel,
    handle,
    get,
    html,
    rate,
    code,
    search,
    status,
    searchIndex,
    mayHavePosts,
    setPrefs,
    prefs: () => prefs
  }
}

describe('the search page', () => {
  it('searches for the query and shows what was found', async () => {
    const { get, search } = setup()

    const response = await get('casement://search/?q=a+bread')

    expect(search).toHaveBeenCalledWith('a bread', CHOICE)
    expect(response.status).toBe(200)
    expect(Object.fromEntries(response.headers)).toEqual(PAGE_HEADERS)
    expect(await response.text()).toContain('one.example')
  })

  it('is the same page with or without the final slash', async () => {
    const { get, search } = setup()

    expect((await get('casement://search?q=bread')).status).toBe(200)
    expect(search).toHaveBeenCalledWith('bread', CHOICE)
  })

  it('trims the query and cuts it at 300 characters without splitting an emoji', async () => {
    const { get, search } = setup()
    const long = `${'a'.repeat(299)}🍞tail`

    await get(`casement://search/?q=${encodeURIComponent(`  ${long}  `)}`)

    expect(search).toHaveBeenCalledWith(`${'a'.repeat(299)}🍞`, CHOICE)
  })

  it.each([
    'casement://search/',
    'casement://search/?q=+++',
    'casement://search',
    // Where a tab left on the answer to a pressed button is restored.
    'casement://search/rate'
  ])(
    'asks no source for %s',
    async (url) => {
      const { html, search } = setup()

      const page = await html(url)

      expect(search).not.toHaveBeenCalled()
      expect(page).toContain('name="q"')
      expect(page).not.toContain('No results')
    }
  )

  it.each(['casement://other/?q=a', 'casement://search/elsewhere', 'casement://search:1/'])(
    'has nothing at %s',
    async (url) => {
      const { get, search } = setup()

      const response = await get(url)

      expect(response.status).toBe(404)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(search).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['POST', 'casement://search/'],
    ['PUT', 'casement://search/?q=a'],
    ['PUT', 'casement://search/rate']
  ])('refuses %s %s', async (method, url) => {
    const { handle, search, setPrefs } = setup()

    const response = await handle(new Request(url, { method }))

    expect(response.status).toBe(405)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(search).not.toHaveBeenCalled()
    expect(setPrefs).not.toHaveBeenCalled()
  })
})

describe('what the sources answered', () => {
  const HN = 'Hacker News did not respond.'
  const LIMIT = "Stack Exchange's daily limit is used up. Try again tomorrow."

  it('says that everything else is shown only when results are', async () => {
    const { html, search } = setup()
    const lists = [[result('one.example')]]

    search.mockResolvedValue({ asked: 3, lists, notes: [HN, LIMIT] })
    const shown = await html()
    expect(shown).toContain(`<p>${HN} Showing everything else.</p>`)
    expect(shown).toContain('used up. Try again tomorrow.</p>')

    // The source answered, but ranking drops what shares no word with the search.
    search.mockResolvedValue({ asked: 3, lists, notes: [HN, LIMIT] })
    const empty = await html('casement://search/?q=unrelated')
    expect(empty).toContain('No results for "unrelated" from the sources that answered.')
    expect(empty).toContain(`<p>${HN}</p>`)
    expect(empty).not.toContain('Showing everything else')
  })

  it.each([
    ['every source answers', { asked: 2, lists: [[], []], notes: [] }, 'No results for "bread".'],
    ['no source answers', { asked: 1, lists: [], notes: [HN] }, HN]
  ])('says no more than it knows when %s', async (_name, outcome, text) => {
    const { html, search } = setup()
    search.mockResolvedValue(outcome)

    const page = await html()

    expect(page).toContain(`<p>${text}</p>`)
    expect(page.includes('No results')).toBe(outcome.lists.length > 0)
    expect(page).toContain('Search Google instead')
  })

  it('says so when every source is off, and leaves the blocklist alone', async () => {
    const { deps, html, search } = setup()
    const aiSites = vi.spyOn(deps, 'aiSites')
    search.mockResolvedValue({ asked: 0, lists: [], notes: [] })

    const page = await html()

    expect(page).toContain('No sources are switched on.')
    expect(page).not.toContain(FAILED)
    expect(aiSites).not.toHaveBeenCalled()
  })
})

describe('the index', () => {
  const SILENT = 'The index did not respond.'
  const post = (site: string): SourceResult => ({
    ...result(site),
    fullText: 'With butter, and all of the post.',
    kind: 'personal',
    facts: ['Personal site', 'Published 2016'],
    credit: { text: 'Small Web list', url: 'https://list.example/' }
  })
  /** As setup, with posts in the index. */
  function filled(found = ['blog.example']) {
    const all = setup()
    Object.assign(all.status, { feeds: 47_000, visited: 47_000, posts: 10 })
    all.mayHavePosts.mockReturnValue(true)
    all.searchIndex.mockResolvedValue(found.map(post))
    return all
  }

  it('is ranked together with the outside sources, by the search as it was typed', async () => {
    const { html, search, searchIndex } = filled()

    const page = await html('casement://search/?q=How+do+I+bake+the+Bread')

    expect(searchIndex.mock.calls).toEqual([['How do I bake the Bread']])
    expect(search).toHaveBeenCalledOnce()
    expect(await html()).toMatch(/blog\.example\/bread.*one\.example\/bread.*two\.example\/bread/s)
    expect(page).not.toContain(SILENT)
  })

  it('shows its facts, and never all of a post', async () => {
    const page = await filled().html()

    expect(page).toContain('Personal site · Published 2016 · <a href="https://list.example/">')
    expect(page).not.toContain('all of the post')
  })

  it('is asked at the same time as the outside sources', async () => {
    const { get, search, searchIndex } = filled()
    search.mockReturnValue(new Promise(() => {}))
    searchIndex.mockReturnValue(new Promise(() => {}))

    void get()
    await Promise.resolve()

    expect(search).toHaveBeenCalledOnce()
    expect(searchIndex).toHaveBeenCalledOnce()
  })

  it('is no source while it has no posts', async () => {
    const { html, search, searchIndex, status } = setup()
    Object.assign(status, { feeds: 47_000, visited: 3 })
    search.mockResolvedValue({ asked: 0, lists: [], notes: [] })

    expect(await html()).toContain('No sources are switched on.')
    expect(searchIndex).not.toHaveBeenCalled()
  })

  it('answers alone when the outside sources are off', async () => {
    const { html, search } = filled()
    search.mockResolvedValue({ asked: 0, lists: [], notes: [] })

    expect(await html()).toContain('https://blog.example/bread')
    expect(await html('casement://search/?q=unrelated')).toContain(
      '<p>No results for "unrelated".</p>'
    )
  })

  it('leaves the other results when it fails, and says so without the reason', async () => {
    const { html, search, searchIndex } = filled()
    searchIndex.mockRejectedValue(new Error('secret'))

    const page = await html()
    expect(page).toContain(`<p>${SILENT} Showing everything else.</p>`)
    expect(page).toContain('https://one.example/bread')
    expect(page).not.toContain('secret')

    search.mockResolvedValue({ asked: 1, lists: [[]], notes: [] })
    const empty = await html()
    expect(empty).toContain('No results for "bread" from the sources that answered.')
    expect(empty).toContain(`<p>${SILENT}</p>`)
  })

  it('is not taken for switched off when it alone was asked and failed', async () => {
    const { html, search, searchIndex } = filled()
    search.mockResolvedValue({ asked: 0, lists: [], notes: [] })
    searchIndex.mockRejectedValue(new Error('secret'))

    const page = await html()

    expect(page).toContain(`<p>${SILENT}</p>`)
    expect(page).not.toMatch(/No sources|No results/)
  })

  it('is not asked while it is being deleted, and the page claims no more than that', async () => {
    const { html, search, searchIndex, status } = filled()
    status.pause = 'deleting'
    const note = '<p>The index is being deleted.</p>'

    const page = await html()
    expect(page).toContain(note)
    expect(page).toContain('https://one.example/bread')

    search.mockResolvedValue({ asked: 0, lists: [], notes: [] })
    const alone = await html()
    expect(alone).toContain(note)
    expect(alone).not.toMatch(/No sources|No results/)
    expect(searchIndex).not.toHaveBeenCalled()
  })

  it('does not say how much is built while it is being deleted', async () => {
    const { html, status } = setup()
    Object.assign(status, { feeds: 47_517, visited: 6_176 })
    expect(await html()).toContain('Index: 12% built')
    status.pause = 'deleting'
    expect(await html()).not.toContain('Index:')
  })

  it('shows a page found by another source as well only once', async () => {
    const page = await filled(['one.example']).html()

    expect(page.split('href="https://one.example/bread"')).toHaveLength(2)
  })

  it.each([
    [0, 0, null],
    [47_517, 0, 'Index: 0% built'],
    [47_517, 6_176, 'Index: 12% built'],
    [1000, 949, 'Index: 94% built'],
    [1000, 950, null],
    [1000, 1000, null]
  ])('of %i sites with %i visited gives the line %s', async (feeds, visited, line) => {
    const { html, status } = setup()
    Object.assign(status, { feeds, visited })

    const page = await html()

    if (line) expect(page).toContain(`>${line}<`)
    else expect(page).not.toContain('Index:')
  })
})

describe('in a panel that guests may control', () => {
  it('shows results without Boost or Block', async () => {
    const { html, panel } = setup()
    panel.mayRate = false

    const page = await html()

    expect(page).toContain('https://one.example/bread')
    expect(page).not.toContain('method="post"')
  })

  it('refuses a button on a page from before, and saves nothing', async () => {
    const { code, rate, html, panel, setPrefs } = setup()
    const issued = await code()
    panel.mayRate = false

    const response = await rate({ code: issued, action: 'block', site: 'one.example' })

    expect(response.status).toBe(200)
    const page = await response.text()
    expect(page).toContain(SHARED)
    expect(page).toMatch(/name="q"[^>]*value="bread"/)
    expect(page).not.toContain('No results')
    expect(page).not.toContain('method="post"')
    expect(setPrefs).not.toHaveBeenCalled()
    expect(await html()).not.toContain('Blocked one.example.')
  })

  it('gives the same reason for a code it does not know', async () => {
    const { rate, panel } = setup()
    panel.mayRate = false

    const page = await (await rate({ code: 'x', action: 'block', site: 'one.example' })).text()

    expect(page).toContain(SHARED)
    expect(page).not.toContain(OUT_OF_DATE)
  })

  it('goes by the moment the answer is ready, not when the search began', async () => {
    const { html, panel, search } = setup()
    search.mockImplementation(async () => {
      panel.mayRate = false
      return { asked: 1, lists: [[result('one.example')]], notes: [] }
    })

    expect(await html()).not.toContain('method="post"')
  })

  it('keeps Undo for the next page of a panel that may use it', async () => {
    const { code, rate, html, panel } = setup()
    await rate({ code: await code(), action: 'block', site: 'one.example' })

    panel.mayRate = false
    expect(await html()).not.toContain('Undo')
    panel.mayRate = true
    expect(await html()).toContain('>Undo<')
  })

  it('can boost again once that has ended', async () => {
    const { code, rate, panel, prefs } = setup()
    panel.mayRate = false
    await rate({ code: 'x' })
    panel.mayRate = true

    await rate({ code: await code(), action: 'boost', site: 'one.example' })

    expect(prefs().boosted).toEqual(['one.example'])
  })
})

describe('boosting and blocking', () => {
  it('boosts a site and goes back to the search', async () => {
    const { code, rate, prefs } = setup()

    const response = await rate({
      code: await code('casement://search/?q=bread+%26+butter'),
      action: 'boost',
      site: 'one.example'
    })

    expect(prefs()).toEqual({ boosted: ['one.example'], blocked: [] })
    expect(response.status).toBe(303)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const to = new URL(response.headers.get('location')!)
    expect(`${to.protocol}//${to.host}${to.pathname}`).toBe('casement://search/')
    expect(to.searchParams.get('q')).toBe('bread & butter')
  })

  it.each([
    ['boost', { boosted: ['one.example'], blocked: ['elsewhere.example'] }],
    ['block', { boosted: ['elsewhere.example'], blocked: ['one.example'] }],
    ['clear', { boosted: [], blocked: [] }]
  ])('%s removes what covers the site and would contradict it', async (action, after) => {
    const { code, rate, prefs, setPrefs } = setup(['one.example'])
    const issued = await code()
    // Changed after the page was made, as from Settings or another panel.
    const elsewhere = action === 'clear' ? [] : ['elsewhere.example']
    setPrefs({
      boosted: action === 'boost' ? [] : ['example', 'one.example', ...elsewhere],
      blocked: action === 'block' ? [] : ['example', 'one.example', ...elsewhere]
    })

    await rate({ code: issued, action, site: 'one.example' })

    expect(prefs()).toEqual(after)
  })

  it('keeps an entry for a subdomain, which does not cover the site', async () => {
    const { code, rate, prefs, setPrefs } = setup(['one.example'])
    const issued = await code()
    setPrefs({ boosted: [], blocked: ['blog.one.example'] })

    await rate({ code: issued, action: 'boost', site: 'one.example' })

    expect(prefs()).toEqual({ boosted: ['one.example'], blocked: ['blog.one.example'] })
  })

  it.each(['boost', 'block'])('%s keeps other entries and lists the site once', async (action) => {
    const { code, rate, prefs, setPrefs } = setup(['one.example'])
    const issued = await code()
    const listed = ['other.example', 'one.example']
    const before =
      action === 'boost'
        ? { boosted: listed, blocked: ['bad.example'] }
        : { boosted: ['good.example'], blocked: listed }
    setPrefs(before)

    await rate({ code: issued, action, site: 'one.example' })

    expect(prefs()).toEqual(before)
  })

  it('says once what was blocked, and can undo it', async () => {
    const { code, rate, html, prefs } = setup()
    const blocked = await rate({ code: await code(), action: 'block', site: 'one.example' })
    const next = blocked.headers.get('location')!

    const after = await html(next)

    expect(after).toContain('Blocked one.example.')
    expect(after).toContain('>Undo<')
    expect(after).not.toContain('https://one.example/bread')
    expect(await html(next)).not.toContain('Blocked one.example.')

    const undo = /name="code" value="([0-9a-f]+)"/.exec(after)![1]
    const response = await rate({ code: undo, action: 'clear', site: 'one.example' })
    expect(response.status).toBe(303)
    expect(prefs()).toEqual({ boosted: [], blocked: [] })
  })

  it('keeps the notice for the search it belongs to', async () => {
    const { code, rate, html } = setup()
    await rate({ code: await code(), action: 'block', site: 'one.example' })

    expect(await html('casement://search/?q=other')).not.toContain('Blocked one.example.')
    expect(await html()).toContain('Blocked one.example.')
  })

  it('offers Undo even when nothing is left to show', async () => {
    const { code, rate, html, prefs } = setup(['one.example'])
    await rate({ code: await code(), action: 'block', site: 'one.example' })
    const after = await html()

    expect(after).toContain('No results')
    const undo = /name="code" value="([0-9a-f]+)"/.exec(after)![1]
    await rate({ code: undo, action: 'clear', site: 'one.example' })
    expect(prefs().blocked).toEqual([])
  })

  it('drops the notice for a site that is no longer blocked', async () => {
    const { code, rate, html, setPrefs } = setup()
    await rate({ code: await code(), action: 'block', site: 'one.example' })
    setPrefs({ boosted: [], blocked: [] })

    expect(await html()).not.toContain('Blocked one.example.')
    // Dropped, not held back until the site is blocked again.
    setPrefs({ boosted: [], blocked: ['one.example'] })
    expect(await html()).not.toContain('Blocked one.example.')
  })

  it('keeps only the newest 200 notices', async () => {
    const { code, rate, html, setPrefs } = setup()
    // Different searches with the same main word, so the results match them all.
    const url = (i: number) => `casement://search/?q=bread${'.'.repeat(i)}`
    for (let i = 0; i <= 200; i++) {
      await rate({ code: await code(url(i)), action: 'block', site: 'one.example' })
      setPrefs({ boosted: [], blocked: [] })
    }
    setPrefs({ boosted: [], blocked: ['one.example'] })

    expect(await html(url(0))).not.toContain('Blocked one.example.')
    expect(await html(url(1))).toContain('Blocked one.example.')
  })

  const refused = async (response: Response) => {
    expect(response.status).toBe(200)
    const page = await response.text()
    expect(page).toContain(OUT_OF_DATE)
    expect(page).toMatch(/name="q"[^>]*value=""/)
    expect(page).not.toContain('No results')
    expect(page).not.toContain('method="post"')
  }

  it('takes a code only once', async () => {
    const { code, rate, setPrefs } = setup()
    const issued = await code()
    await rate({ code: issued, action: 'boost', site: 'one.example' })

    await refused(await rate({ code: issued, action: 'boost', site: 'two.example' }))
    expect(setPrefs).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['an unknown code', { code: 'f'.repeat(32), action: 'block', site: 'one.example' }],
    ['no code', { action: 'block', site: 'one.example' }]
  ])('changes nothing for %s', async (_name, fields) => {
    const { code, rate, setPrefs } = setup()
    await code()

    await refused(await rate(fields as Record<string, string>))
    expect(setPrefs).not.toHaveBeenCalled()
  })

  it.each([
    ['a site that was not on the page', { action: 'block', site: 'three.example' }],
    ['an unknown action', { action: 'delete', site: 'one.example' }]
  ])('changes nothing for %s, and uses the code up', async (_name, fields) => {
    const { code, rate, setPrefs } = setup()
    const issued = await code()

    await refused(await rate({ code: issued, ...fields }))
    await refused(await rate({ code: issued, action: 'block', site: 'one.example' }))
    expect(setPrefs).not.toHaveBeenCalled()
  })

  it('treats a body that is not a form as having no code', async () => {
    const { handle, setPrefs } = setup()

    await refused(
      await handle(
        new Request('casement://search/rate', {
          method: 'POST',
          headers: { 'content-type': 'multipart/form-data; boundary=x' },
          body: 'not a form'
        })
      )
    )
    expect(setPrefs).not.toHaveBeenCalled()
  })

  it('spends no code on a page with nothing to press', async () => {
    const { code, html, rate } = setup()
    const first = await code()
    for (let i = 0; i < 200; i++) await html('casement://search/?q=unrelated')

    expect((await rate({ code: first, action: 'boost', site: 'one.example' })).status).toBe(303)
  })

  it('keeps only the newest 200 codes', async () => {
    const { code, rate, setPrefs } = setup()
    const first = await code()
    const second = await code()
    for (let i = 0; i < 199; i++) await code()

    await refused(await rate({ code: first, action: 'boost', site: 'one.example' }))
    expect(setPrefs).not.toHaveBeenCalled()
    expect((await rate({ code: second, action: 'boost', site: 'one.example' })).status).toBe(303)
  })
})

describe('when something goes wrong', () => {
  const failed = async (response: Response) => {
    expect(response.status).toBe(200)
    const page = await response.text()
    expect(page).toContain(FAILED)
    expect(page).toMatch(/name="q"[^>]*value="bread"/)
    expect(page).toContain('https://www.google.com/search?q=bread')
    expect(page).not.toContain('No results')
    expect(page).not.toContain('secret')
  }

  it.each(['choice', 'prefs', 'aiSites'] as const)('says so when %s throws', async (name) => {
    const { deps, get } = setup()
    deps[name] = () => {
      throw new Error('secret')
    }

    await failed(await get())
  })

  it('says so when the search fails, without logging it', async () => {
    const logs = (['log', 'warn', 'error', 'info', 'debug'] as const).map((level) =>
      vi.spyOn(console, level)
    )
    const { get, search } = setup()
    search.mockRejectedValue(new Error('secret'))

    await failed(await get())
    for (const log of logs) expect(log).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  it('says so when a choice cannot be saved', async () => {
    const { code, rate, setPrefs } = setup()
    const issued = await code()
    setPrefs.mockImplementation(() => {
      throw new Error('secret')
    })

    await failed(await rate({ code: issued, action: 'block', site: 'one.example' }))
  })
})
