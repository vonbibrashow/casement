import { app, powerMonitor, protocol, session, utilityProcess, type Session } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import shippedList from './ai-blocklist.txt?raw'
import { getSettings, onSettingsChange, setSettings } from '../settings'
import { createAiSites } from './aiSites'
import { IndexClient } from './index/client'
import { mayIndex } from './index/conditions'
import { createSearchHandler, type SearchHandler } from './service'
import { Sources, type FetchLike } from './sources'

/** Has no effect once the app is ready, so it must be called before that. */
export function registerSearchScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'casement', privileges: { standard: true, secure: true } }
  ])
}

const PROXY_CHECK_MS = 60 * 1000

const indexFile = (): string => join(app.getPath('userData'), 'search-index.db')

/** The app's one index. */
export const searchIndex = new IndexClient({
  spawn: () => {
    // Its output is ignored, so that no search or address can end up in a log.
    const started = utilityProcess.fork(join(__dirname, 'indexer.js'), [indexFile()], {
      serviceName: 'Casement search index',
      stdio: 'ignore'
    })
    // Without a listener, a fatal error in there would be thrown in here. 'exit' follows it.
    started.on('error', () => {})
    return started
  },
  now: () => performance.now(),
  hasIndex: () => existsSync(indexFile())
})

/** From now on the index follows the settings, the battery and the proxy. Call once the app is ready. */
export function startIndex(): void {
  // Until the answer is known.
  let proxied = true
  let told = ''
  const update = (): void => {
    const { searchEngine, indexPaused, indexSpeed } = getSettings()
    const pause = mayIndex({
      engine: searchEngine,
      paused: indexPaused,
      onBattery: powerMonitor.isOnBatteryPower(),
      proxied
    })
    // Most calls bring no change, and telling the index again would restart its next step.
    const news = `${pause} ${indexSpeed}`
    if (news === told) return
    told = news
    searchIndex.configure(pause, indexSpeed)
  }
  const checkProxy = async (): Promise<void> => {
    // Only asks which proxy this address would go through. Nothing is sent to it.
    const proxy = await session.defaultSession
      .resolveProxy('https://example.org/')
      .catch(() => 'unknown')
    proxied = proxy !== 'DIRECT'
    update()
  }

  update()
  void checkProxy()
  const timer = setInterval(() => void checkProxy(), PROXY_CHECK_MS)
  powerMonitor.on('on-battery', update)
  powerMonitor.on('on-ac', update)
  onSettingsChange(update)
  app.on('will-quit', () => {
    clearInterval(timer)
    void searchIndex.stop()
  })
}

/** Also pauses it, or it would start to fill again at once. */
export function deleteIndex(): Promise<void> {
  setSettings({ indexPaused: true })
  return searchIndex.deleteIndex()
}

function createHandler(): SearchHandler {
  // Without "persist:" it lives in memory only, and it shares nothing with the panels.
  const outside = session.fromPartition('casement-search')
  const fetch: FetchLike = (url, init) =>
    outside.fetch(url, { ...init, credentials: 'omit', headers: { 'user-agent': 'Casement' } })

  return createSearchHandler({
    sources: new Sources(fetch),
    index: searchIndex,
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
