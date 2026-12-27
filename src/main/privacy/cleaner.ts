import { app, session } from 'electron'
import { readFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { PanelState, PrivacyPreview, PrivacyRules } from '@shared/types'
import { DEFAULT_RULES, hostOf, partitionHosts } from './rules'
import { shouldForget } from './rules'
import { pendingWrites, retryWhileLocked, writeFileAtomic } from '../atomicWrite'
import { loadApp, saveApp } from '../workspace/persistence'
import { allHistoryUrls, pruneWhere } from '../history'
import { listPanelPartitions, originsToForget, visitedOrigins, webOrigin } from './origins'

const rulesPath = (): string => join(app.getPath('userData'), 'privacy.json')

export async function loadRules(): Promise<PrivacyRules> {
  try {
    const parsed = JSON.parse(await retryWhileLocked(() => readFile(rulesPath(), 'utf8'))) as Partial<PrivacyRules>
    return { ...DEFAULT_RULES, ...parsed }
  } catch {
    return { ...DEFAULT_RULES }
  }
}

export async function saveRules(rules: PrivacyRules): Promise<void> {
  const target = rulesPath()
  // Half a file would read as the defaults, which have Forget on exit switched off.
  await writeFileAtomic(target, JSON.stringify(rules, null, 2), undefined, async () => {
    await mkdir(dirname(target), { recursive: true })
  })
}

export type { CleanupReport } from '@shared/types'
type CleanupReport = import('@shared/types').CleanupReport

/**
 * Dry run over saved history so the user can see exactly which sites the
 * current rules would forget — and confirm nothing they care about is in it —
 * before anything is deleted.
 */
export async function previewCleanup(rules: PrivacyRules): Promise<PrivacyPreview> {
  const state = await loadApp()
  const hosts = new Set<string>()
  for (const ws of state?.workspaces ?? []) {
    for (const panel of Object.values(ws.panels)) {
      for (const tab of panel.tabs) {
        // The search page and other internal addresses have a host but are not sites.
        if (webOrigin(tab.url)) hosts.add(hostOf(tab.url))
      }
    }
  }
  const { forget, keep } = partitionHosts([...hosts], rules)
  return { forget: forget.sort(), keep: keep.sort() }
}

// Sessions are cleared a batch at a time, so that a profile with many closed
// panels still finishes inside the time quitting allows.
const SESSIONS_AT_ONCE = 8

/** Remove one panel session's matching cookies, then its matching site storage. */
async function clearSession(
  partition: string,
  seenUrls: string[],
  rules: PrivacyRules,
  forgotten: Set<string>,
  report: CleanupReport
): Promise<void> {
  const ses = session.fromPartition(partition)

  // Cookies: inspect each one and drop only those whose domain matches.
  // Unreadable cookies must not leave the storage behind as well.
  const cookies = await ses.cookies.get({}).catch((): Electron.Cookie[] => [])
  const cookieHosts: string[] = []
  for (const c of cookies) {
    const host = (c.domain ?? '').replace(/^\./, '').toLowerCase().replace(/^www\./, '')
    if (!shouldForget(host, rules)) continue
    cookieHosts.push(host)
    forgotten.add(host)
    try {
      // Not cookies.remove: that also takes same-named cookies of parent
      // domains. Setting this one again, already expired, touches only it.
      await ses.cookies.set({
        // Always https: an http address may not overwrite a name that a Secure
        // cookie on a related domain also uses.
        url: `https://${(c.domain ?? '').replace(/^\./, '')}${c.path ?? '/'}`,
        name: c.name,
        // A nameless cookie with an empty value is refused. It expires at once anyway.
        value: 'x',
        // Naming the domain would turn a host-only cookie into a different one.
        ...(c.hostOnly ? {} : { domain: c.domain }),
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        sameSite: c.sameSite,
        expirationDate: 1
      })
      report.cookiesRemoved++
    } catch (err) {
      // Expiring a cookie that has already gone does not throw, so this is real.
      console.error(`Could not remove a cookie for ${c.domain}`, err)
    }
  }

  // Site storage (localStorage, IndexedDB, service workers, cache). One call for
  // all origins, which keeps quitting inside its time limit, and in all contexts,
  // so that data a site stored while embedded in another goes too.
  const origins = originsToForget(seenUrls, cookieHosts, rules)
  // Given no origins, clearData wipes the whole session.
  if (origins.length === 0) return
  await ses.clearData({
    origins,
    // Never 'cookies': here it matches whole registrable domains, which would take
    // kept sites' cookies. The matching ones are removed one by one above.
    dataTypes: ['backgroundFetch', 'cache', 'fileSystems', 'indexedDB', 'localStorage', 'serviceWorkers'],
    originMatchingMode: 'origin-in-all-contexts'
  })
}

/**
 * Strip every host matching the forget rules from the history and the saved
 * workspace, then clear its cookies + site storage across all panel sessions.
 * Everything not matched is left untouched.
 */
export async function runCleanup(rules: PrivacyRules): Promise<CleanupReport> {
  const report: CleanupReport = { hosts: [], cookiesRemoved: 0, tabsRemoved: 0, historyRemoved: 0 }
  if (!rules.enabled) return report

  // Reading past a save still in progress would write the older state back over it.
  await pendingWrites()
  const state = await loadApp()
  const forgotten = new Set<string>()

  // Sites are gathered before anything is pruned. History and saved tabs name
  // sites whose storage is cleared even when the entries themselves are kept.
  const tabUrls = (state?.workspaces ?? []).flatMap((ws) =>
    Object.values(ws.panels).flatMap((panel) => panel.tabs.map((t) => t.url))
  )
  const historyUrls = await allHistoryUrls()
  const visited = visitedOrigins()
  const seenUrls = [...visited, ...tabUrls, ...historyUrls]
  // Reported hosts are what "Clear now" closes, so history only counts here when
  // it is being cleared.
  for (const url of [...visited, ...tabUrls, ...(rules.clearHistory ? historyUrls : [])]) {
    const host = hostOf(url)
    if (shouldForget(host, rules)) forgotten.add(host)
  }

  // What the user would see comes first, in case quitting runs out of time.
  // Browsing history: drop recorded visits to forgotten hosts.
  if (rules.clearHistory) {
    report.historyRemoved = await pruneWhere((url) => shouldForget(hostOf(url), rules))
  }

  // Saved tabs pointing at forgotten hosts. A failed save must not leave the
  // sessions uncleared, so it is reported at the end.
  let failedSave: { error: unknown } | null = null
  if (rules.clearHistory && state) {
    let changed = false
    for (const ws of state.workspaces) {
      const panels: Record<string, PanelState> = {}
      for (const [pid, panel] of Object.entries(ws.panels)) {
        const kept = panel.tabs.filter((t) => {
          const drop = shouldForget(hostOf(t.url), rules)
          if (drop) {
            report.tabsRemoved++
            changed = true
          }
          return !drop
        })
        // A panel must always have at least one tab.
        panels[pid] =
          kept.length > 0
            ? { ...panel, tabs: kept, activeTabId: kept.some((t) => t.id === panel.activeTabId) ? panel.activeTabId : kept[0].id }
            : {
                ...panel,
                tabs: [
                  {
                    id: `${pid}::fresh`,
                    url: 'about:blank',
                    title: 'New Tab',
                    canGoBack: false,
                    canGoForward: false,
                    isLoading: false,
                    status: 'sleeping'
                  }
                ],
                activeTabId: `${pid}::fresh`
              }
      }
      ws.panels = panels
    }
    if (changed) {
      try {
        await saveApp(state)
      } catch (error) {
        failedSave = { error }
      }
    }
  }

  const queue = await listPanelPartitions(app.getPath('userData'))
  await Promise.all(
    Array.from({ length: SESSIONS_AT_ONCE }, async () => {
      for (let partition = queue.pop(); partition; partition = queue.pop()) {
        try {
          await clearSession(partition, seenUrls, rules, forgotten, report)
        } catch (err) {
          console.error(`Could not clear ${partition}`, err)
        }
      }
    })
  )

  if (failedSave) throw failedSave.error
  report.hosts = [...forgotten].sort()
  return report
}
