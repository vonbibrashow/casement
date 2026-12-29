import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Session } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppSettings } from '@shared/types'

const fake = vi.hoisted(() => ({
  settings: {} as Partial<AppSettings>,
  asked: [] as string[],
  hits: [] as object[],
  settingsChanged: () => {},
  folder: '',
  app: null as unknown as EventEmitter,
  power: null as unknown as EventEmitter,
  onBattery: false,
  proxy: async (_url: string) => 'DIRECT',
  fork: (..._args: unknown[]): unknown => null
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => fake.folder,
    on: (event: string, listener: () => void) => fake.app.on(event, listener)
  },
  powerMonitor: {
    isOnBatteryPower: () => fake.onBattery,
    on: (event: string, listener: () => void) => fake.power.on(event, listener)
  },
  utilityProcess: { fork: (...args: unknown[]) => fake.fork(...args) },
  protocol: {},
  session: {
    defaultSession: { resolveProxy: (url: string) => fake.proxy(url) },
    fromPartition: () => ({
      fetch: async (address: string) => {
        const url = new URL(address)
        fake.asked.push(url.searchParams.get('site') ?? url.hostname)
        return Response.json(url.hostname === 'hn.algolia.com' ? { hits: fake.hits } : { items: [] })
      }
    })
  }
}))
vi.mock('./aiSites', () => ({ createAiSites: () => () => new Set() }))
vi.mock('../settings', () => ({
  getSettings: () => fake.settings,
  setSettings: (next: Partial<AppSettings>) => {
    Object.assign(fake.settings, next)
    fake.settingsChanged()
  },
  onSettingsChange: (listener: () => void) => (fake.settingsChanged = listener)
}))

import { installSearch, setGuestCheck } from './install'

type Handle = (request: Request) => Promise<Response>

/** The search page as the panel with this partition gets it. */
function install(partition: string): Handle {
  let handle!: Handle
  const handleScheme = (_scheme: string, handler: Handle) => (handle = handler)
  installSearch({ protocol: { handle: handleScheme } } as unknown as Session, partition)
  return handle
}
const handle = install('persist:panel-a')

// Replies are remembered, so every test searches for its own words.
const search = async (query: string): Promise<string> =>
  (await handle(new Request(`casement://search/?q=${query}`))).text()

beforeEach(() => {
  fake.settings = {
    searchHackerNews: true,
    searchStackExchange: true,
    stackExchangeSites: ['cooking', 'superuser'],
    boostedSites: [],
    blockedSites: []
  }
  fake.asked = []
  fake.hits = []
})

it('asks the sources chosen in Settings', async () => {
  await search('rye')
  expect(fake.asked).toEqual(['hn.algolia.com', 'cooking', 'superuser'])
})

it('follows a change made in Settings from the next search on', async () => {
  fake.settings.searchHackerNews = false
  await search('oats')
  expect(fake.asked).toEqual(['cooking', 'superuser'])
  fake.asked = []
  fake.settings = { ...fake.settings, searchHackerNews: true, searchStackExchange: false }
  await search('barley')
  expect(fake.asked).toEqual(['hn.algolia.com'])
})

it('saves a block pressed on the page', async () => {
  fake.settings.boostedSites = ['kept.test']
  fake.hits = [{ objectID: '1', title: 'Spelt flour', url: 'https://mill.test/spelt' }]
  const code = /name="code" value="(\w+)"/.exec(await search('spelt'))![1]
  const body = new URLSearchParams({ code, site: 'mill.test', action: 'block' })
  await handle(new Request('casement://search/rate', { method: 'POST', body }))
  expect(fake.settings).toMatchObject({ boostedSites: ['kept.test'], blockedSites: ['mill.test'] })
})

it('refuses Block only in the panel that guests may control, and only for as long', async () => {
  const other = install('persist:panel-b')
  fake.hits = [{ objectID: '1', title: 'Millet flour', url: 'https://mill.test/millet' }]
  const open = async (panel: Handle) =>
    (await panel(new Request('casement://search/?q=millet'))).text()
  const block = async (panel: Handle, page: string) => {
    const code = /name="code" value="(\w+)"/.exec(page)![1]
    const body = new URLSearchParams({ code, site: 'mill.test', action: 'block' })
    return panel(new Request('casement://search/rate', { method: 'POST', body }))
  }
  const [before, elsewhere] = [await open(handle), await open(other)]

  let controlled = 'persist:panel-a'
  setGuestCheck((partition) => partition === controlled)
  expect(await (await block(handle, before)).text()).toContain('shared with control')
  expect(await open(handle)).not.toContain('method="post"')
  expect(fake.settings.blockedSites).toEqual([])
  expect((await block(other, elsewhere)).status).toBe(303)

  fake.settings.blockedSites = []
  controlled = ''
  expect((await block(handle, await open(handle))).status).toBe(303)
  expect(fake.settings.blockedSites).toEqual(['mill.test'])
})

describe('startIndex', () => {
  const HOUR = 60 * 60 * 1000
  let forked: { args: unknown[]; process: EventEmitter & { sent: unknown[]; kill(): void } }[]
  let client: typeof import('./install').searchIndex
  let installed: typeof import('./install')

  beforeEach(() => {
    vi.useFakeTimers()
    fake.folder = mkdtempSync(join(tmpdir(), 'casement-install-'))
    fake.app = new EventEmitter()
    fake.power = new EventEmitter()
    fake.onBattery = false
    fake.proxy = async () => 'DIRECT'
    forked = []
    fake.fork = (...args) => {
      const sent: unknown[] = []
      const process = Object.assign(new EventEmitter(), {
        sent,
        postMessage: (message: unknown) => sent.push(message),
        kill: vi.fn()
      })
      forked.push({ args, process })
      return process
    }
    Object.assign(fake.settings, { searchEngine: 'casement', indexPaused: false, indexSpeed: 2000 })
  })
  afterEach(() => {
    fake.app.emit('will-quit')
    vi.useRealTimers()
    rmSync(fake.folder, { recursive: true })
  })

  const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
  async function start(): Promise<void> {
    vi.resetModules()
    installed = await import('./install')
    client = installed.searchIndex
    installed.startIndex()
  }
  const change = (next: Partial<AppSettings>): void => {
    Object.assign(fake.settings, next)
    fake.settingsChanged()
  }

  it('starts the process with its output ignored, on the file in the profile', async () => {
    await start()
    await pass(0)
    expect(forked).toHaveLength(1)
    expect(forked[0].args).toEqual([
      expect.stringMatching(/indexer\.js$/),
      [join(fake.folder, 'search-index.db')],
      expect.objectContaining({ stdio: 'ignore' })
    ])
    expect(forked[0].process.sent).toEqual([{ kind: 'configure', run: true, perDay: 2000 }])
    // Without a listener this would throw here, in the main process.
    forked[0].process.emit('error', 'FatalError', '', '')
  })

  it('lets nothing run before the proxy is known', async () => {
    writeFileSync(join(fake.folder, 'search-index.db'), '')
    let reply = (_proxy: string): void => {}
    fake.proxy = () => new Promise((resolve) => (reply = resolve))
    await start()
    await pass(HOUR / 2)
    expect(client.status().pause).toBe('proxy')
    expect(forked[0].process.sent).toEqual([{ kind: 'configure', run: false, perDay: 2000 }])
    reply('DIRECT')
    await pass(0)
    expect(client.status().pause).toBeNull()
  })

  it.each([
    ['a proxy', async () => 'PROXY 127.0.0.1:8080'],
    ['a proxy that may be skipped', async () => 'DIRECT;PROXY 127.0.0.1:8080'],
    ['no answer', async () => Promise.reject(new Error('no'))]
  ])('stays off with %s', async (_name, proxy) => {
    fake.proxy = proxy
    await start()
    await pass(0)
    expect(client.status().pause).toBe('proxy')
    expect(forked).toHaveLength(0)
  })

  it('looks at the proxy every minute', async () => {
    await start()
    await pass(0)
    fake.proxy = async () => 'PROXY 127.0.0.1:8080'
    await pass(HOUR / 60)
    expect(client.status().pause).toBe('proxy')
    fake.proxy = async () => 'DIRECT'
    await pass(HOUR / 60)
    expect(client.status().pause).toBeNull()
  })

  it('tells nobody anything while the proxy and the settings stay the same', async () => {
    await start()
    await pass(0)
    const told = vi.fn()
    client.onStatus(told)
    await pass(HOUR)
    change({ searchHackerNews: false })
    expect(told).not.toHaveBeenCalled()
    expect(forked[0].process.sent).toHaveLength(1)
  })

  it('follows the battery and the settings at once', async () => {
    await start()
    await pass(0)
    fake.onBattery = true
    fake.power.emit('on-battery')
    expect(client.status().pause).toBe('battery')
    fake.onBattery = false
    fake.power.emit('on-ac')
    expect(client.status().pause).toBeNull()
    change({ indexSpeed: 500 })
    expect(forked[0].process.sent.at(-1)).toEqual({ kind: 'configure', run: true, perDay: 500 })
    change({ indexPaused: true })
    expect(forked[0].process.sent.at(-1)).toEqual({ kind: 'configure', run: false, perDay: 500 })
  })

  it('starts nothing for another search engine until Casement is chosen', async () => {
    fake.settings.searchEngine = 'google'
    await start()
    await pass(HOUR)
    expect(forked).toHaveLength(0)
    change({ searchEngine: 'casement' })
    expect(forked).toHaveLength(1)
  })

  it('gives its posts to the search page', async () => {
    Object.assign(fake.settings, { searchHackerNews: false, searchStackExchange: false })
    await start()
    await pass(0)
    const { process } = forked[0]
    const counts = { feeds: 100, visited: 50, posts: 9, bytes: 1 }
    process.emit('message', { kind: 'status', ...counts, stopped: null })
    let handle!: Handle
    const protocol = { handle: (_scheme: string, handler: Handle) => (handle = handler) }
    installed.installSearch({ protocol } as unknown as Session, 'persist:panel-a')

    const reply = handle(new Request('casement://search/?q=the+Rye'))
    await pass(0)
    const asked = process.sent.at(-1) as { id: number }
    expect(asked).toMatchObject({ kind: 'search', query: 'the Rye' })
    const post = {
      url: 'https://blog.test/rye',
      title: 'Rye <b>',
      snippet: '',
      fullText: 'rye',
      kind: 'personal',
      date: null,
      facts: ['Personal site'],
      credit: { text: 'List', url: 'https://list.test/' },
      siteLimit: 2
    }
    process.emit('message', { kind: 'results', id: asked.id, results: [post] })
    const page = await (await reply).text()
    expect(page).toContain('<a href="https://blog.test/rye">Rye &lt;b&gt;</a>')
    expect(page).toContain('Index: 50% built')
  })

  describe('on the search page, before the index has reported anything', () => {
    const SILENT = 'The index did not respond.'
    const file = (): string => join(fake.folder, 'search-index.db')
    function open(query: string): Promise<Response> {
      let handle!: Handle
      const protocol = { handle: (_scheme: string, handler: Handle) => (handle = handler) }
      installed.installSearch({ protocol } as unknown as Session, 'persist:panel-a')
      return handle(new Request(`casement://search/?q=${query}`))
    }
    const useOutside = (on: boolean): void => {
      Object.assign(fake.settings, { searchHackerNews: on, searchStackExchange: false })
      fake.hits = [{ objectID: '1', title: 'Rye flour', url: 'https://mill.test/rye' }]
    }

    describe.each([
      ['waits to be restarted', 1],
      ['has failed for good', 4]
    ])('and %s', (_name, crashes) => {
      beforeEach(async () => {
        writeFileSync(file(), '')
        await start()
        await pass(0)
        for (let i = 0; i < crashes; i++) {
          if (i) await pass(HOUR / 60)
          forked.at(-1)!.process.emit('exit', 1)
        }
      })

      it('says so with the outside sources off', async () => {
        useOutside(false)
        const page = await (await open('rye')).text()
        expect(page).toContain(`<p>${SILENT}</p>`)
        expect(page).not.toMatch(/No sources|No results/)
      })

      it('says so beside the results of the others', async () => {
        useOutside(true)
        const page = await (await open('rye')).text()
        expect(page).toContain(`<p>${SILENT} Showing everything else.</p>`)
        expect(page).toContain('https://mill.test/rye')
      })
    })

    it('waits for a slow start, for 3 seconds', async () => {
      useOutside(false)
      writeFileSync(file(), '')
      await start()
      let page = ''
      void open('rye').then(async (reply) => (page = await reply.text()))
      await pass(2999)
      expect(page).toBe('')
      await pass(1)
      expect(page).toContain(SILENT)
    })

    it('knows of no source in a new profile', async () => {
      useOutside(false)
      await start()
      await pass(0)
      expect(await (await open('rye')).text()).toContain('No sources are switched on.')
      expect(forked[0].process.sent).toHaveLength(1)
    })
  })

  it('pauses the index before deleting it, and keeps it paused when that fails', async () => {
    await start()
    await pass(0)
    const { process } = forked[0]
    const failed = expect(installed.deleteIndex()).rejects.toThrow()
    expect(fake.settings.indexPaused).toBe(true)
    expect(process.sent.slice(-2)).toEqual([
      { kind: 'configure', run: false, perDay: 2000 },
      { kind: 'delete' }
    ])
    process.emit('exit', 1)
    await failed
    expect(client.status().pause).toBe('paused')
    await pass(HOUR)
    expect(forked).toHaveLength(1)
  })

  it('ends everything when the app quits', async () => {
    await start()
    await pass(0)
    fake.app.emit('will-quit')
    expect(forked[0].process.kill).toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
