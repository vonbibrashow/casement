import { randomBytes } from 'node:crypto'
import { matchesSite } from './blocklist'
import { FAILED_NOTE, PAGE_HEADERS, renderPage, type PageModel } from './page'
import { rank } from './rank'
import type { SourceChoice, Sources } from './sources'
import type { SitePrefs } from './types'

export interface SearchDeps {
  sources: Pick<Sources, 'search'>
  choice(): SourceChoice
  prefs(): SitePrefs
  setPrefs(next: SitePrefs): void
  aiSites(): Set<string>
}

const QUERY_LENGTH = 300
/** How many codes, and how many pending notices, are held. */
const KEPT = 200
const OUT_OF_DATE = 'This page is out of date. Please search again.'
const ACTIONS = ['boost', 'block', 'clear'] as const

type Action = (typeof ACTIONS)[number]

/** What one page's code may do. */
interface Issued {
  query: string
  sites: Set<string>
}

// By code points, so a cut never leaves half of an emoji behind. The result survives a second
// pass unchanged, so the query after a redirect is the one the notice was saved under.
const tidy = (query: string): string =>
  Array.from(query.trim()).slice(0, QUERY_LENGTH).join('').trimEnd()

const NO_STORE = { 'cache-control': 'no-store' }

const show = (page: Partial<PageModel>): Response =>
  new Response(
    renderPage({ query: '', results: [], notes: [], code: '', notice: null, ...page }),
    { headers: PAGE_HEADERS }
  )

function keepNewest<V>(map: Map<string, V>, key: string, value: V): void {
  // Set anew, a key counts as the newest: a Map lists its keys in the order they were added.
  map.delete(key)
  map.set(key, value)
  if (map.size > KEPT) map.delete(map.keys().next().value!)
}

/** The preferences after the user presses a button for the site. */
function rated({ boosted, blocked }: SitePrefs, action: Action, site: string): SitePrefs {
  // An entry for the site or a parent of it would otherwise still apply to the site.
  const others = (entries: string[]) => entries.filter((entry) => !matchesSite(site, [entry]))
  const including = (entries: string[]) => (entries.includes(site) ? entries : [...entries, site])
  if (action === 'boost') return { boosted: including(boosted), blocked: others(blocked) }
  if (action === 'block') return { boosted: others(boosted), blocked: including(blocked) }
  return { boosted: others(boosted), blocked: others(blocked) }
}

export function createSearchHandler(deps: SearchDeps): (request: Request) => Promise<Response> {
  const codes = new Map<string, Issued>()
  /** By query: the site just blocked, to be said on the next page for that search. */
  const justBlocked = new Map<string, string>()

  function issue(issued: Issued): string {
    const code = randomBytes(16).toString('hex')
    keepNewest(codes, code, issued)
    return code
  }

  async function search(query: string): Promise<Response> {
    if (!query) return show({})
    try {
      const { lists, notes } = await deps.sources.search(query, deps.choice())
      const prefs = deps.prefs()
      const results = rank(query, lists, prefs, deps.aiSites())
      const sites = new Set(results.map((result) => result.site))
      const blocked = justBlocked.get(query)
      let notice: PageModel['notice'] = null
      justBlocked.delete(query)
      // Unblocked since, in Settings or another panel, the notice would be untrue.
      if (blocked !== undefined && matchesSite(blocked, prefs.blocked)) {
        sites.add(blocked)
        notice = { text: `Blocked ${blocked}.`, undoSite: blocked }
      }
      // A page with nothing to press must not push out the code of one that has.
      const code = sites.size ? issue({ query, sites }) : ''
      return show({ query, results, notes, notice, code })
    } catch {
      // Not logged: an error's message can hold the search words.
      return show({ query, notes: [FAILED_NOTE] })
    }
  }

  async function rate(request: Request): Promise<Response> {
    // A body that is not a form has no code, and is treated like any other bad one.
    const form = await request.formData().catch(() => new FormData())
    const code = String(form.get('code'))
    const issued = codes.get(code)
    // Used up even if what follows is refused.
    codes.delete(code)
    const site = String(form.get('site'))
    const action = ACTIONS.find((known) => known === form.get('action'))
    if (!issued || !action || !issued.sites.has(site)) return show({ notes: [OUT_OF_DATE] })

    const { query } = issued
    try {
      deps.setPrefs(rated(deps.prefs(), action, site))
    } catch {
      return show({ query, notes: [FAILED_NOTE] })
    }
    if (action === 'block') keepNewest(justBlocked, query, site)
    const location = `casement://search/?${new URLSearchParams({ q: query })}`
    return new Response(null, { status: 303, headers: { location, ...NO_STORE } })
  }

  return async (request) => {
    const url = new URL(request.url)
    const isPage = url.pathname === '' || url.pathname === '/'
    if (url.host !== 'search' || (!isPage && url.pathname !== '/rate')) {
      return new Response('Not found', { status: 404, headers: NO_STORE })
    }
    if (isPage && request.method === 'GET') return search(tidy(url.searchParams.get('q') ?? ''))
    // A tab left on the answer to a pressed button is saved with this address, and restored.
    if (request.method === 'GET') return show({})
    if (!isPage && request.method === 'POST') return rate(request)
    return new Response('Method not allowed', { status: 405, headers: NO_STORE })
  }
}
