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
let previewCleanup: typeof import('./cleaner').previewCleanup
let noteVisitedOrigin: typeof import('./origins').noteVisitedOrigin
let loadRules: typeof import('./cleaner').loadRules
let saveRules: typeof import('./cleaner').saveRules
let writeFileAtomic: typeof import('../atomicWrite').writeFileAtomic

interface FakeCookie {
  // A leading dot marks a domain cookie, as Electron reports it.
  domain: string
  name: string
  path?: string
  secure?: boolean
  httpOnly?: boolean
  sameSite?: string
}
// What each panel session holds, and what was asked of it.
const sessions = vi.hoisted(() => ({
  cookies: {} as Record<string, FakeCookie[]>,
  unreadable: new Set<string>(),
  broken: new Set<string>(),
  unclearable: new Set<string>(),
  cleared: {} as Record<string, string[]>,
  clears: [] as Record<string, unknown>[],
  writes: [] as Record<string, unknown>[],
  failingCookies: new Set<string>(),
  // Runs whenever a session's cookies are read.
  onRead: null as (() => Promise<void>) | null,
  active: 0,
  peak: 0
}))

// Makes every attempt to replace a file fail, and in-place writes stop half way.
const disk = vi.hoisted(() => ({ failing: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    writeFile: async (file: string, data: string, encoding?: BufferEncoding) => {
      await real.writeFile(file, disk.failing ? data.slice(0, data.length / 2) : data, encoding)
      if (disk.failing) throw new Error('crashed')
    },
    rename: async (from: string, to: string) => {
      if (disk.failing) throw new Error('crashed')
      await real.rename(from, to)
    }
  }
})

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
            await sessions.onRead?.()
            if (sessions.unreadable.has(partition)) throw new Error('unreadable')
            return (sessions.cookies[partition] ?? []).map((c) => ({ ...c, hostOnly: !c.domain.startsWith('.') }))
          },
          // As Chromium does it: every cookie of that name the url would be sent.
          remove: async (url: string, name: string) => {
            const { hostname, pathname, protocol } = new URL(url)
            const sent = (c: FakeCookie): boolean =>
              (c.domain.startsWith('.') ? `.${hostname}`.endsWith(c.domain) : hostname === c.domain) &&
              pathname.startsWith(c.path ?? '/') &&
              (!c.secure || protocol === 'https:')
            sessions.cookies[partition] = sessions.cookies[partition].filter((c) => c.name !== name || !sent(c))
          },
          // Setting a cookie already expired deletes only the exact match.
          set: async (details: {
            url: string
            name: string
            value?: string
            domain?: string
            path?: string
            expirationDate?: number
          }) => {
            sessions.writes.push(details)
            if (sessions.failingCookies.has(details.name)) throw new Error('refused')
            if (!details.name && !details.value) throw new Error('EXCLUDE_NO_COOKIE_CONTENT')
            const { protocol, hostname } = new URL(details.url)
            const related = (c: FakeCookie): boolean => {
              const host = `.${c.domain.replace(/^\./, '')}`
              return `.${hostname}`.endsWith(host) || host.endsWith(`.${hostname}`)
            }
            if (protocol === 'http:' && sessions.cookies[partition].some((c) => c.secure && c.name === details.name && related(c)))
              throw new Error('EXCLUDE_OVERWRITE_SECURE')
            if (!details.expirationDate || details.expirationDate * 1000 > Date.now()) throw new Error('not expired')
            const domain = details.domain ? `.${details.domain.replace(/^\./, '')}` : new URL(details.url).hostname
            sessions.cookies[partition] = sessions.cookies[partition].filter(
              (c) => c.name !== details.name || c.domain !== domain || (c.path ?? '/') !== (details.path ?? '/')
            )
          }
        },
        clearData: async (options: { origins?: string[] }) => {
          sessions.clears.push(options)
          if (sessions.unclearable.has(partition)) throw new Error('failed')
          // Without origins the real call wipes the whole session.
          ;(sessions.cleared[partition] ??= []).push(...(options.origins?.length ? options.origins : ['everything']))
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

async function writeState(...others: string[]): Promise<void> {
  const tabs = [
    tab('t1', 'https://tabs.forget.test/'),
    tab('t2', 'https://keep.forget.test/'),
    ...others.map((url, i) => tab(`other-${i}`, url))
  ]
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
  Object.assign(sessions, { cookies: {}, cleared: {}, clears: [], writes: [], onRead: null, active: 0, peak: 0 })
  for (const set of [sessions.unreadable, sessions.broken, sessions.unclearable, sessions.failingCookies]) set.clear()
  disk.failing = false
  vi.resetModules()
  ;({ runCleanup, previewCleanup, loadRules, saveRules } = await import('./cleaner'))
  ;({ writeFileAtomic } = await import('../atomicWrite'))
  ;({ noteVisitedOrigin } = await import('./origins'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('saveRules', () => {
  it('round-trips, and the last of overlapping saves wins', async () => {
    await Promise.all([saveRules({ ...rules, enabled: false }), saveRules(rules)])
    expect(await loadRules()).toEqual(rules)
  })

  // Half a file reads as the defaults, which have Forget on exit switched off.
  it('keeps the old rules when a save is cut short', async () => {
    await saveRules(rules)
    disk.failing = true
    await expect(saveRules({ ...rules, clearAdult: true })).rejects.toThrow('crashed')
    expect(await loadRules()).toEqual(rules)
  })
})

describe('previewCleanup', () => {
  it('lists the sites of saved tabs, and nothing that is not a site', async () => {
    await writeState('casement://search/?q=bread', 'about:blank', 'file://server/x', 'http://plain.test/')
    expect(await previewCleanup(rules)).toEqual({
      forget: ['tabs.forget.test'],
      keep: ['keep.forget.test', 'plain.test']
    })
  })
})

describe('runCleanup', () => {
  it('clears closed panels, including sites that set no cookie', async () => {
    await addPartition('panel-closed')
    noteVisitedOrigin('https://seen.forget.test/')
    await runCleanup(rules)
    expect(sessions.cleared['persist:panel-closed']).toEqual(
      expect.arrayContaining(['https://forget.test', 'http://www.forget.test', 'https://seen.forget.test'])
    )
  })

  it('removes exactly the matching cookies, not others of the same name', async () => {
    await addPartition('panel-a')
    const parent = { domain: '.example.com', name: 'sid', path: '/' }
    sessions.cookies['persist:panel-a'] = [
      parent,
      { domain: 'ads.example.com', name: 'sid', path: '/' },
      { domain: '.ads.example.com', name: 'sid', path: '/a', secure: true, httpOnly: true, sameSite: 'lax' }
    ]
    const report = await runCleanup({ ...rules, forgetDomains: ['ads.example.com'] })
    expect(sessions.cookies['persist:panel-a']).toEqual([parent])
    expect(report.cookiesRemoved).toBe(2)
    expect(sessions.writes).toContainEqual({
      url: 'https://ads.example.com/a',
      name: 'sid',
      value: 'x',
      domain: '.ads.example.com',
      path: '/a',
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
      expirationDate: 1
    })
  })

  // 'cookies' here would take whole registrable domains, kept sites included.
  it('clears every origin in one call, in all contexts and without cookies', async () => {
    await addPartition('panel-a')
    await runCleanup(rules)
    expect(sessions.clears).toEqual([
      {
        origins: ['https://forget.test', 'https://www.forget.test', 'http://forget.test', 'http://www.forget.test'],
        dataTypes: ['backgroundFetch', 'cache', 'fileSystems', 'indexedDB', 'localStorage', 'serviceWorkers'],
        originMatchingMode: 'origin-in-all-contexts'
      }
    ])
  })

  it('never calls clearData without origins', async () => {
    await addPartition('panel-a')
    await runCleanup({ ...rules, forgetDomains: [] })
    expect(sessions.clears).toEqual([])
  })

  // Chromium refuses to let an http address overwrite a Secure cookie's name.
  it('removes a non-Secure cookie that shares its name with a Secure parent', async () => {
    await addPartition('panel-a')
    const parent = { domain: '.example.com', name: 'sid', secure: true }
    sessions.cookies['persist:panel-a'] = [parent, { domain: 'ads.example.com', name: 'sid' }]
    await runCleanup({ ...rules, forgetDomains: ['ads.example.com'] })
    expect(sessions.cookies['persist:panel-a']).toEqual([parent])
  })

  it('removes a cookie with no name', async () => {
    await addPartition('panel-a')
    sessions.cookies['persist:panel-a'] = [{ domain: 'forget.test', name: '' }]
    await runCleanup(rules)
    expect(sessions.cookies['persist:panel-a']).toEqual([])
  })

  it('logs a cookie it cannot remove, without its name, and removes the rest', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await addPartition('panel-a')
    const stuck = { domain: '.forget.test', name: 'secret-name' }
    sessions.cookies['persist:panel-a'] = [stuck, { domain: 'forget.test', name: 'next' }]
    sessions.failingCookies.add('secret-name')
    const report = await runCleanup(rules)
    expect(sessions.cookies['persist:panel-a']).toEqual([stuck])
    expect(report.cookiesRemoved).toBe(1)
    expect(logged).toHaveBeenCalledExactlyOnceWith('Could not remove a cookie for .forget.test', new Error('refused'))
    logged.mockRestore()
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
    expect(sessions.cookies['persist:panel-a']).toEqual([{ domain: 'keep.forget.test', name: 'b' }])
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

  it('prunes history and saved tabs before it touches any session', async () => {
    await addPartition('panel-a')
    await writeState()
    const seen: string[] = []
    sessions.onRead = async () => void seen.push(await saved('workspace.json'), await saved('history.json'))
    await runCleanup(rules)
    expect(seen).toHaveLength(2)
    expect(seen.join()).not.toMatch(/(tabs|past)\.forget\.test/)
  })

  it('clears the sessions even when the workspace cannot be saved, then reports the failure', async () => {
    await addPartition('panel-a')
    await writeState()
    disk.failing = true
    await expect(runCleanup(rules)).rejects.toThrow('crashed')
    expect(sessions.cleared['persist:panel-a']).toContain('https://tabs.forget.test')
    expect(await saved('workspace.json')).toContain('tabs.forget.test')
  })

  it('strips the newest save, not the file from before it', async () => {
    await writeState()
    const newer = (await saved('workspace.json')).replace('"name":"W"', '"name":"Newer"')
    const slow = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50))
    void writeFileAtomic(join(dir, 'workspace.json'), newer, undefined, slow)
    await runCleanup(rules)
    expect(await saved('workspace.json')).toContain('Newer')
    expect(await saved('workspace.json')).not.toContain('tabs.forget.test')
  })

  it('still clears storage when cookies cannot be read', async () => {
    await addPartition('panel-a')
    sessions.unreadable.add('persist:panel-a')
    await runCleanup(rules)
    expect(sessions.cleared['persist:panel-a']).toContain('https://forget.test')
  })

  it('carries on past a session that fails, without logging the sites', async () => {
    for (const name of ['panel-a', 'panel-b', 'panel-c']) await addPartition(name)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    sessions.broken.add('persist:panel-a')
    sessions.unclearable.add('persist:panel-b')
    await runCleanup(rules)
    expect(sessions.cleared['persist:panel-c']).toHaveLength(4)
    expect(logged).toHaveBeenCalledTimes(2)
    expect(logged).toHaveBeenCalledWith('Could not clear persist:panel-b', new Error('failed'))
    expect(logged.mock.calls.flat().join(' ')).not.toContain('forget.test')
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
