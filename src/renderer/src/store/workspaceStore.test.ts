import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_RULES } from '../../../main/privacy/rules'
import type { AppState, CleanupReport, TabState, WorkspaceDoc } from '@shared/types'

// What the store asked of the main process, in order.
let calls: string[]
let saved: AppState[]
let reports: CleanupReport[]
// Re-imported per test: the store keeps its mirror of native views in module memory.
let useWorkspace: typeof import('./workspaceStore').useWorkspace

const tab = (id: string, url: string): TabState => ({
  id,
  url,
  title: id,
  canGoBack: false,
  canGoForward: false,
  isLoading: false,
  status: 'live'
})
const workspace = (id: string): WorkspaceDoc => ({
  id,
  name: id,
  icon: 'x',
  layout: { type: 'panel', id: `panel-${id}` },
  panels: {
    [`panel-${id}`]: {
      id: `panel-${id}`,
      tabs: [tab(`${id}-gone`, 'https://www.forget.test/'), tab(`${id}-kept`, 'https://other.test/')],
      activeTabId: `${id}-gone`
    }
  },
  focusedPanelId: `panel-${id}`
})
const report = (hosts: string[], n: number): CleanupReport => ({
  hosts,
  cookiesRemoved: n,
  tabsRemoved: n,
  historyRemoved: n
})
const rules = { ...DEFAULT_RULES, enabled: true, forgetDomains: ['forget.test'] }

const savedTabs = (): string[] =>
  saved.at(-1)!.workspaces.flatMap((w) => Object.values(w.panels).flatMap((p) => p.tabs.map((t) => t.id)))
const passesAndCloses = (): string[] => calls.filter((c) => c === 'clearNow' || c.startsWith('destroyTab'))

beforeEach(async () => {
  calls = []
  saved = []
  reports = []
  vi.useFakeTimers()
  vi.stubGlobal('window', {
    workspace: {
      getSettings: async () => ({ sleepAfterMinutes: 5, maxLiveTabs: 16, newTabUrl: 'about:blank' }),
      loadApp: async () => ({ version: 3, workspaces: [workspace('a'), workspace('b')], activeWorkspaceId: 'a' }),
      onTabUpdate: () => {},
      onShareUpdate: () => {},
      ensurePanel: async () => {},
      createTab: async () => {},
      activateTab: async () => {},
      destroyPanel: async () => {},
      destroyTab: async (_panel: string, id: string) => void calls.push(`destroyTab ${id}`),
      saveApp: async (state: AppState) => {
        saved.push(state)
        return { ok: true }
      },
      clearNow: async () => {
        calls.push('clearNow')
        return reports.shift()!
      }
    }
  })
  vi.resetModules()
  ;({ useWorkspace } = await import('./workspaceStore'))
  await useWorkspace.getState().init()
  await vi.advanceTimersByTimeAsync(400)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('forgetHosts', () => {
  it('closes the tabs and saves every workspace without them', async () => {
    useWorkspace.getState().forgetHosts(['forget.test'])
    await vi.advanceTimersByTimeAsync(400)
    expect(calls).toEqual(['destroyTab a-gone'])
    expect(savedTabs()).toEqual(['a-kept', 'b-kept'])
  })
})

describe('clearSitesNow', () => {
  it('clears, closes the matching tabs, then clears again', async () => {
    reports = [report(['forget.test'], 2), report(['forget.test', 'late.forget.test'], 1)]
    const done = await useWorkspace.getState().clearSitesNow(rules)
    expect(passesAndCloses()).toEqual(['clearNow', 'destroyTab a-gone', 'clearNow'])
    expect(done).toEqual(report(['forget.test', 'late.forget.test'], 3))
    await vi.advanceTimersByTimeAsync(400)
    expect(savedTabs()).toEqual(['a-kept', 'b-kept'])
  })

  it('makes one pass when the first finds no sites', async () => {
    reports = [report([], 0)]
    expect(await useWorkspace.getState().clearSitesNow(rules)).toEqual(report([], 0))
    expect(passesAndCloses()).toEqual(['clearNow'])
  })

  it('leaves tabs open and makes one pass when history is kept', async () => {
    reports = [report(['forget.test'], 1)]
    const done = await useWorkspace.getState().clearSitesNow({ ...rules, clearHistory: false })
    expect(done).toEqual(report(['forget.test'], 1))
    expect(passesAndCloses()).toEqual(['clearNow'])
  })
})
