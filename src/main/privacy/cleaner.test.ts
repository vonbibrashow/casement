import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrivacyRules, TabState } from '@shared/types'
import { DEFAULT_RULES } from './rules'

// Stands in for the profile folder; a fresh temporary directory per test.
let dir: string
// Re-imported per test: history and visited origins live in module memory.
let runCleanup: typeof import('./cleaner').runCleanup
let noteVisitedOrigin: typeof import('./origins').noteVisitedOrigin

interface FakeCookie {
  domain: string
  name: string
}
// What each panel session holds, and what was asked of it.
const sessions = vi.hoisted(() => ({
  cookies: {} as Record<string, FakeCookie[]>,
  unreadable: new Set<string>(),
  broken: new Set<string>(),
  failingOrigins: new Set<string>(),
  cleared: {} as Record<string, string[]>,
  storages: new Set<string>(),
  removed: [] as string[],
  active: 0,
  peak: 0
}))

vi.mock('electron', () => ({
  app: { getPath: () => dir },
  session: {
    fromPartition: (partition: string) => {
      if (sessions.broken.has(partition)) throw new Error('no session')
      return {
        cookies: {
          get: async () => {
            sessions.peak = Math.max(sessions.peak, ++sessions.active)
            await new Promise((r) => setTimeout(r, 5))
            sessions.active--
            if (sessions.unreadable.has(partition)) throw new Error('unreadable')
            return sessions.cookies[partition] ?? []
          },
          remove: async (url: string, name: string) => void sessions.removed.push(`${url} ${name}`)
        },
        clearStorageData: async ({ origin, storages }: { origin: string; storages: string[] }) => {
          for (const s of storages) sessions.storages.add(s)
          if (sessions.failingOrigins.has(origin)) throw new Error('failed')
          ;(sessions.cleared[partition] ??= []).push(origin)
        }
      }
    }
  }
}))

const rules: PrivacyRules = {
  ...DEFAULT_RULES,
  enabled: true,
  clearAdult: false,
  forgetDomains: ['forget.test'],
  keepDomains: ['keep.forget.test']
}

const tab = (id: string, url: string): TabState => ({
  id,
  url,
  title: url,
  canGoBack: false,
  canGoForward: false,
  isLoading: false,
  status: 'live'
})

async function addPartition(name: string): Promise<void> {
  await mkdir(join(dir, 'Partitions', name), { recursive: true })
}

async function writeState(): Promise<void> {
  const tabs = [tab('t1', 'https://tabs.forget.test/'), tab('t2', 'https://keep.forget.test/')]
  const panel = { id: 'panel-a', tabs, activeTabId: 't1' }
  const doc = {
    id: 'w',
    name: 'W',
    icon: 'x',
    layout: { type: 'panel', id: 'panel-a' },
    panels: { 'panel-a': panel },
    focusedPanelId: 'panel-a'
  }
  await writeFile(join(dir, 'workspace.json'), JSON.stringify({ version: 3, workspaces: [doc], activeWorkspaceId: 'w' }))
  await writeFile(
    join(dir, 'history.json'),
    JSON.stringify([{ id: 'h', url: 'https://past.forget.test:8443/x', title: 'x', visitedAt: Date.now(), visits: 1 }])
  )
}

const saved = async (file: string): Promise<string> => readFile(join(dir, file), 'utf8')

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'casement-clean-'))
  Object.assign(sessions, { cookies: {}, cleared: {}, removed: [], active: 0, peak: 0 })
  for (const set of [sessions.unreadable, sessions.broken, sessions.failingOrigins, sessions.storages]) set.clear()
  vi.resetModules()
  ;({ runCleanup } = await import('./cleaner'))
  ;({ noteVisitedOrigin } = await import('./origins'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('runCleanup', () => {
  it('clears closed panels, including sites that set no cookie', async () => {
    await addPartition('panel-closed')
    noteVisitedOrigin('https://seen.forget.test/')
    await runCleanup(rules)
    expect(sessions.cleared['persist:panel-closed']).toEqual(
      expect.arrayContaining(['https://forget.test', 'http://www.forget.test', 'https://seen.forget.test'])
    )
  })

  // An origin-wide cookie clear also takes the parent domain's cookies.
  it('leaves cookies to the one-by-one removal', async () => {
    await addPartition('panel-a')
    sessions.cookies['persist:panel-a'] = [
      { domain: '.example.com', name: 'parent' },
      { domain: 'ads.example.com', name: 'ad' }
    ]
    await runCleanup({ ...rules, forgetDomains: ['ads.example.com'] })
    expect(sessions.removed).toEqual(['http://ads.example.com/ ad'])
    expect(sessions.storages).toContain('localstorage')
    expect(sessions.storages).not.toContain('cookies')
    expect(sessions.storages).not.toContain('websql')
  })

  it('reports every matching host it saw, and no unseen rule domain', async () => {
    await addPartition('panel-a')
    await writeState()
    noteVisitedOrigin('https://www.seen.forget.test/')
    noteVisitedOrigin('https://other.test/')
    sessions.cookies['persist:panel-a'] = [
      { domain: '.cookie.forget.test', name: 'a' },
      { domain: 'keep.forget.test', name: 'b' }
    ]
    const report = await runCleanup(rules)
    expect(report.hosts).toEqual(['cookie.forget.test', 'past.forget.test', 'seen.forget.test', 'tabs.forget.test'])
    expect(sessions.removed).toEqual(['http://cookie.forget.test/ a'])
    expect(report).toMatchObject({ cookiesRemoved: 1, tabsRemoved: 1, historyRemoved: 1 })
    expect(await saved('workspace.json')).not.toContain('tabs.forget.test')
    expect(await saved('history.json')).not.toContain('past.forget.test')
    expect(sessions.cleared['persist:panel-a']).toEqual(
      expect.arrayContaining(['https://past.forget.test:8443', 'https://tabs.forget.test', 'https://cookie.forget.test'])
    )
  })

  it('keeps tabs and history when history clearing is off, but still clears storage', async () => {
    await addPartition('panel-a')
    await writeState()
    const report = await runCleanup({ ...rules, clearHistory: false })
    expect(await saved('workspace.json')).toContain('tabs.forget.test')
    expect(await saved('history.json')).toContain('past.forget.test')
    expect(sessions.cleared['persist:panel-a']).toEqual(
      expect.arrayContaining(['https://past.forget.test:8443', 'https://tabs.forget.test'])
    )
    expect(report.hosts).toEqual(['tabs.forget.test'])
  })

  it('still clears storage when cookies cannot be read', async () => {
    await addPartition('panel-a')
    sessions.unreadable.add('persist:panel-a')
    await runCleanup(rules)
    expect(sessions.cleared['persist:panel-a']).toContain('https://forget.test')
  })

  it('carries on past a failing session or origin', async () => {
    await addPartition('panel-a')
    await addPartition('panel-b')
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    sessions.broken.add('persist:panel-a')
    sessions.failingOrigins.add('https://forget.test')
    await runCleanup(rules)
    expect(sessions.cleared['persist:panel-b']).toHaveLength(3)
    expect(logged).toHaveBeenCalledOnce()
    logged.mockRestore()
  })

  it('works through sessions eight at a time', async () => {
    for (let i = 0; i < 20; i++) await addPartition(`panel-${i}`)
    await runCleanup(rules)
    expect(sessions.peak).toBe(8)
    expect(Object.keys(sessions.cleared)).toHaveLength(20)
  })

  it('does nothing while switched off', async () => {
    await addPartition('panel-a')
    await runCleanup({ ...rules, enabled: false })
    expect(sessions.cleared).toEqual({})
  })
})
