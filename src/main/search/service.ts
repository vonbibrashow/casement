import { randomBytes } from 'node:crypto'
import type { IndexStatus } from '@shared/types'
import { matchesSite } from './blocklist'
import { PAGE_HEADERS, renderPage, type PageModel } from './page'
import { rank } from './rank'
import { NO_REPLY, type SourceChoice, type SourceOutcome, type Sources } from './sources'
import type { SitePrefs, SourceResult } from './types'

export interface SearchDeps {
  sources: Pick<Sources, 'search'>
  /** The app's own index. It limits the time a search takes itself. */
  index: {
    search(query: string): Promise<SourceResult[]>
    status(): IndexStatus
    mayHavePosts(): boolean
  }
  choice(): SourceChoice
  prefs(): SitePrefs
  setPrefs(next: SitePrefs): void
  aiSites(): Set<string>
}

/**
 * Answers one panel's request. `mayRate` says whether that panel may boost and block just now:
 * the choices apply to the whole app, so a guest who controls the panel may not make them.
 */
export type SearchHandler = (request: Request, mayRate: () => boolean) => Promise<Response>

const QUERY_LENGTH = 300
/** How many codes, and how many pending notices, are held. */
const KEPT = 200
const OUT_OF_DATE = 'This page is out of date. Please search again.'
const FAILED_NOTE = 'Something went wrong with this search.'
const DELETING_NOTE = 'The index is being deleted.'
const SHARED_NOTE = 'Boost and Block are off while this panel is shared with control.'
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
    renderPage({
      query: '',
      results: [],
      answers: 'none',
      notes: [],
      code: null,
      notice: null,
      indexLine: null,
      ...page
    }),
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

function answersIn({ asked, lists, notes }: SourceOutcome): PageModel['answers'] {
  // A note then says why nothing was asked.
  if (!asked) return notes.length ? 'none' : 'not asked'
  if (!lists.length) return 'none'
  return lists.length < asked ? 'some' : 'all'
}

async function askIndex(index: SearchDeps['index'], query: string): Promise<SourceOutcome> {
  if (index.status().pause === 'deleting') return { asked: 0, lists: [], notes: [DELETING_NOTE] }
  if (!index.mayHavePosts()) return { asked: 0, lists: [], notes: [] }
  try {
    return { asked: 1, lists: [await index.search(query)], notes: [] }
  } catch {
    return { asked: 1, lists: [], notes: [`The index${NO_REPLY}`] }
  }
}

/** Null without an index, and once it is as good as complete: some sites never answer. */
function indexLine({ feeds, visited, pause }: IndexStatus): string | null {
  if (pause === 'deleting' || visited * 100 >= feeds * 95) return null
  return `Index: ${Math.floor((visited * 100) / feeds)}% built`
}

export function createSearchHandler(deps: SearchDeps): SearchHandler {
  const codes = new Map<string, Issued>()
  /** By query: the site just blocked, to be said on the next page for that search. */
  const justBlocked = new Map<string, string>()

  function issue(issued: Issued): string {
    const code = randomBytes(16).toString('hex')
    keepNewest(codes, code, issued)
    return code
  }

  /** The site just blocked in this search, unless that is no longer so. Said only once. */
  function takeNotice(query: string, prefs: SitePrefs): PageModel['notice'] {
    const blocked = justBlocked.get(query)
    justBlocked.delete(query)
    // Unblocked since, in Settings or another panel, the notice would be untrue.
    if (blocked === undefined || !matchesSite(blocked, prefs.blocked)) return null
    return { text: `Blocked ${blocked}.`, undoSite: blocked }
  }

  async function search(query: string, mayRate: () => boolean): Promise<Response> {
    if (!query) return show({})
    try {
      const [outside, own] = await Promise.all([
        deps.sources.search(query, deps.choice()),
        askIndex(deps.index, query)
      ])
      const outcome: SourceOutcome = {
        asked: outside.asked + own.asked,
        lists: [...outside.lists, ...own.lists],
        notes: [...outside.notes, ...own.notes]
      }
      const prefs = deps.prefs()
      // Asking for the AI sites can start a download, which a search of nothing has no use for.
      const results = outcome.asked ? rank(query, outcome.lists, prefs, deps.aiSites()) : []
      const notes = outcome.notes.map((note) =>
        results.length && note.endsWith(NO_REPLY) ? `${note} Showing everything else.` : note
      )
      const page = {
        query,
        results,
        answers: answersIn(outcome),
        notes,
        indexLine: indexLine(deps.index.status())
      }
      // A pending notice is left for a page that can offer its Undo.
      if (!mayRate()) return show(page)

      const notice = takeNotice(query, prefs)
      const sites = new Set(results.map((result) => result.site))
      if (notice) sites.add(notice.undoSite)
      // A page with nothing to press must not push out the code of one that has.
      return show({ ...page, notice, code: sites.size ? issue({ query, sites }) : null })
    } catch {
      // Not logged: an error's message can hold the search words.
      return show({ query, notes: [FAILED_NOTE] })
    }
  }

  async function rate(request: Request, mayRate: () => boolean): Promise<Response> {
    // A body that is not a form has no code, and is treated like any other bad one.
    const form = await request.formData().catch(() => new FormData())
    const code = String(form.get('code'))
    const issued = codes.get(code)
    // Used up even if what follows is refused.
    codes.delete(code)
    // Asked here and not only when the page is made: it may have been open before the sharing began.
    if (!mayRate()) return show({ query: issued?.query ?? '', notes: [SHARED_NOTE] })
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

  return async (request, mayRate) => {
    const url = new URL(request.url)
    const isPage = url.pathname === '' || url.pathname === '/'
    if (url.host !== 'search' || (!isPage && url.pathname !== '/rate')) {
      return new Response('Not found', { status: 404, headers: NO_STORE })
    }
    if (isPage && request.method === 'GET') {
      return search(tidy(url.searchParams.get('q') ?? ''), mayRate)
    }
    // A tab left on the answer to a pressed button is saved with this address, and restored.
    if (request.method === 'GET') return show({})
    if (!isPage && request.method === 'POST') return rate(request, mayRate)
    return new Response('Method not allowed', { status: 405, headers: NO_STORE })
  }
}
