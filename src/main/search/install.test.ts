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

import { installSearch } from './install'

let handle: (request: Request) => Promise<Response>
installSearch({
  protocol: { handle: (_scheme: string, handler: typeof handle) => (handle = handler) }
} as unknown as Session)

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
