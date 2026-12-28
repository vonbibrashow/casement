import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_RULES } from '../../../main/privacy/rules'
import type { AppSettings, AppState, CleanupReport, TabState, WorkspaceDoc } from '@shared/types'

// What the store asked of the main process, in order.
let calls: string[]
let saved: AppState[]
let reports: CleanupReport[]
// The main process's copy, which it also changes by itself when a site is blocked on a page.
let inMain: Partial<AppSettings>
let endDeletion: { resolve(): void; reject(error: Error): void }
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
  inMain = { sleepAfterMinutes: 5, maxLiveTabs: 16, newTabUrl: 'about:blank', blockedSites: ['a.com'] }
  vi.useFakeTimers()
  vi.stubGlobal('window', {
    workspace: {
      getSettings: async () => ({ ...inMain }),
      setSettings: async (next: Partial<AppSettings>) => ({ ...Object.assign(inMain, next) }),
      // Main pauses the index first.
      deleteIndex: () => {
        inMain.indexPaused = true
        return new Promise<void>((resolve, reject) => (endDeletion = { resolve, reject }))
      },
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

describe('settings changed outside the window', () => {
  const without = (gone: string) => (sites: string[]) => sites.filter((site) => site !== gone)

  it('are loaded before Settings opens', async () => {
    inMain.blockedSites = ['a.com', 'b.com']
    const opening = useWorkspace.getState().openSettings()
    expect(useWorkspace.getState().settingsOpen).toBe(false)
    await opening
    expect(useWorkspace.getState().settingsOpen).toBe(true)
    expect(useWorkspace.getState().settings!.blockedSites).toEqual(['a.com', 'b.com'])
  })

  it('survive an edit made from a stale list', async () => {
    inMain.blockedSites = ['a.com', 'b.com']
    await useWorkspace.getState().editSites('blockedSites', without('a.com'))
    expect(inMain.blockedSites).toEqual(['b.com'])
    expect(useWorkspace.getState().settings!.blockedSites).toEqual(['b.com'])
  })

  it('do not come back when two sites are removed at once', async () => {
    inMain.blockedSites = ['a.com', 'b.com', 'c.com']
    const { editSites } = useWorkspace.getState()
    await Promise.all([editSites('blockedSites', without('a.com')), editSites('blockedSites', without('b.com'))])
    expect(inMain.blockedSites).toEqual(['c.com'])
  })
})

describe('deleteIndex', () => {
  const state = () => useWorkspace.getState()
  const outcome = async (end: () => void): Promise<void> => {
    const done = state().deleteIndex()
    await vi.advanceTimersByTimeAsync(0)
    end()
    await done
  }

  it('shows the pause at once, not only when the deletion is over', async () => {
    const done = state().deleteIndex()
    await vi.advanceTimersByTimeAsync(0)
    expect(state().settings!.indexPaused).toBe(true)
    expect(state().indexDeletion).toBe('deleting')
    endDeletion.resolve()
    await done
    expect(state().indexDeletion).toBe('deleted')
  })

  it.each([
    ['deleted', () => endDeletion.resolve()],
    ['failed', () => endDeletion.reject(new Error('no'))]
  ])('says that it %s until the index is started again', async (result, end) => {
    await outcome(end)
    expect(state().indexDeletion).toBe(result)
    await state().updateSettings({ indexSpeed: 500 })
    expect(state().indexDeletion).toBe(result)
    await state().updateSettings({ indexPaused: false })
    await state().updateSettings({ indexPaused: true })
    expect(state().indexDeletion).toBe('none')
  })

  it('stays under way when another setting changes', async () => {
    inMain.indexPaused = false
    const done = state().deleteIndex()
    // Answered before main came to the deletion.
    inMain.indexPaused = false
    await state().updateSettings({ indexSpeed: 500 })
    expect(state().indexDeletion).toBe('deleting')
    endDeletion.resolve()
    await done
  })
})
