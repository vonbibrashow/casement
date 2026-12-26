import { hostOf } from '@shared/host'
import type { PanelState, TabState } from '@shared/types'

/**
 * Drop the tabs on forgotten sites from a workspace's panels. Hosts are compared
 * exactly (ignoring "www."): the list names every host that was forgotten, and
 * matching subdomains too could close a tab on a kept site.
 */
export function forgetTabs(
  panels: Record<string, PanelState>,
  hosts: string[],
  freshTab: () => TabState
): Record<string, PanelState> {
  const gone = new Set(hosts.map((h) => h.toLowerCase().replace(/^www\./, '')))
  const out: Record<string, PanelState> = {}
  for (const [pid, panel] of Object.entries(panels)) {
    const kept = panel.tabs.filter((t) => !gone.has(hostOf(t.url)))
    if (kept.length === panel.tabs.length) {
      out[pid] = panel
    } else if (kept.length === 0) {
      // A panel must always have at least one tab.
      const tab = freshTab()
      out[pid] = { ...panel, tabs: [tab], activeTabId: tab.id }
    } else if (kept.some((t) => t.id === panel.activeTabId)) {
      out[pid] = { ...panel, tabs: kept }
    } else {
      // The newly surfaced tab must be loaded.
      const [first, ...rest] = kept
      out[pid] = { ...panel, tabs: [{ ...first, status: 'live' }, ...rest], activeTabId: first.id }
    }
  }
  return out
}
