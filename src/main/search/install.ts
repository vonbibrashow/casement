import { app, protocol, session, type Session } from 'electron'
import { join } from 'node:path'
import shippedList from './ai-blocklist.txt?raw'
import { getSettings, setSettings } from '../settings'
import { createAiSites } from './aiSites'
import { createSearchHandler, type SearchHandler } from './service'
import { Sources, type FetchLike } from './sources'

/** Has no effect once the app is ready, so it must be called before that. */
export function registerSearchScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'casement', privileges: { standard: true, secure: true } }
  ])
}

function createHandler(): SearchHandler {
  // Without "persist:" it lives in memory only, and it shares nothing with the panels.
  const outside = session.fromPartition('casement-search')
  const fetch: FetchLike = (url, init) =>
    outside.fetch(url, { ...init, credentials: 'omit', headers: { 'user-agent': 'Casement' } })

  return createSearchHandler({
    sources: new Sources(fetch),
    choice: () => {
      const { searchHackerNews, searchStackExchange, stackExchangeSites } = getSettings()
      return {
        hackerNews: searchHackerNews,
        stackExchangeSites: searchStackExchange ? stackExchangeSites : []
      }
    },
    prefs: () => {
      const { boostedSites, blockedSites } = getSettings()
      return { boosted: boostedSites, blocked: blockedSites }
    },
    setPrefs: ({ boosted, blocked }) => {
      setSettings({ boostedSites: boosted, blockedSites: blocked })
    },
    aiSites: createAiSites({
      shipped: shippedList,
      file: join(app.getPath('userData'), 'ai-blocklist.txt'),
      fetch
    })
  })
}

let guestsMayControl: (partition: string) => boolean = () => false

/** Who to ask whether guests may control the panel with this partition just now. */
export function setGuestCheck(check: (partition: string) => boolean): void {
  guestsMayControl = check
}

let handler: SearchHandler | null = null

/** Serve the search page in a panel's session. One handler serves every panel. */
export function installSearch(ses: Session, partition: string): void {
  const answer = (handler ??= createHandler())
  ses.protocol.handle('casement', (request) => answer(request, () => !guestsMayControl(partition)))
}
