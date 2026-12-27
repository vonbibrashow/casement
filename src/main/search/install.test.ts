import type { Session } from 'electron'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AppSettings } from '@shared/types'

const fake = vi.hoisted(() => ({
  settings: {} as Partial<AppSettings>,
  asked: [] as string[],
  hits: [] as object[]
}))

vi.mock('electron', () => ({
  app: { getPath: () => '' },
  protocol: {},
  session: {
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
  setSettings: (next: Partial<AppSettings>) => Object.assign(fake.settings, next)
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
