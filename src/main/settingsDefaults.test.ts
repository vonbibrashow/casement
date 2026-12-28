import { describe, expect, it } from 'vitest'
import type { AppSettings } from '@shared/types'
import { cleanSettings, initialSettings } from './settingsDefaults'

const GOOGLE = { searchEngine: 'google', newTabUrl: 'https://www.google.com' }
const CASEMENT = { searchEngine: 'casement', newTabUrl: 'casement://search/' }
const NEW_FIELDS = {
  searchHackerNews: true,
  searchStackExchange: true,
  stackExchangeSites: ['stackoverflow', 'superuser', 'cooking'],
  boostedSites: [],
  blockedSites: [],
  indexSpeed: 2000,
  indexPaused: false
}

const read = (saved: unknown): AppSettings => initialSettings(JSON.stringify(saved), true).settings

describe('initialSettings', () => {
  it('gives a new install Casement search, and saves that', () => {
    const { settings, save } = initialSettings(null, false)
    expect(settings).toMatchObject({ ...CASEMENT, ...NEW_FIELDS })
    expect(save).toBe(true)
  })

  it('keeps Google for a profile in use that has no settings, and saves that', () => {
    const { settings, save } = initialSettings(null, true)
    expect(settings).toMatchObject({ ...GOOGLE, ...NEW_FIELDS })
    expect(save).toBe(true)
  })

  it.each([true, false])('keeps saved choices and adds the new fields (in use: %s)', (inUse) => {
    const saved = { searchEngine: 'bing', newTabUrl: 'https://example.com', maxLiveTabs: 4 }
    const { settings, save } = initialSettings(JSON.stringify(saved), inUse)
    expect(settings).toMatchObject({ ...saved, ...NEW_FIELDS })
    expect(save).toBe(false)
  })

  it('reads a file that names no engine as Google', () => {
    expect(initialSettings('{}', false).settings).toMatchObject(GOOGLE)
  })

  it.each(['', '{"searchEngine": "bi', 'null', '[]', '"text"', '7'])(
    'uses Google, unsaved, when the file holds %j',
    (raw) => {
      const { settings, save } = initialSettings(raw, false)
      expect(settings).toMatchObject({ ...GOOGLE, ...NEW_FIELDS })
      expect(save).toBe(false)
    }
  )

  it('replaces new fields of the wrong type by their defaults', () => {
    const wrong = {
      searchHackerNews: 'no',
      searchStackExchange: 0,
      stackExchangeSites: 'cooking',
      boostedSites: null,
      blockedSites: { a: 1 },
      indexSpeed: '500',
      indexPaused: 1
    }
    expect(read(wrong)).toMatchObject(NEW_FIELDS)
  })

  it('takes only the index speeds there are', () => {
    expect(read({ indexSpeed: 3000 }).indexSpeed).toBe(2000)
    for (const indexSpeed of [500, 2000, 5000]) expect(read({ indexSpeed })).toMatchObject({ indexSpeed })
  })

  it('keeps choices to turn sources off, and an empty site list', () => {
    const off = { searchHackerNews: false, searchStackExchange: false, stackExchangeSites: [], indexPaused: true }
    expect(read(off)).toMatchObject(off)
  })

  it('cleans saved site lists', () => {
    expect(read({ blockedSites: ['WWW.A.com', 5, null, 'a.com'] }).blockedSites).toEqual(['a.com'])
  })

  it('keeps fields it does not know', () => {
    expect(read({ fromLater: 'kept' })).toHaveProperty('fromLater', 'kept')
  })

  it('never hands out lists that a later start would share', () => {
    initialSettings(null, false).settings.stackExchangeSites.push('changed')
    expect(initialSettings(null, false).settings.stackExchangeSites).toEqual(NEW_FIELDS.stackExchangeSites)
  })
})

describe('cleanSettings', () => {
  const clean = (next: Partial<AppSettings>): AppSettings =>
    cleanSettings({ ...initialSettings(null, true).settings, ...next })

  it('keeps the number limits', () => {
    expect(clean({ sleepAfterMinutes: 0, maxLiveTabs: -2, historyRetentionDays: -1 })).toMatchObject({
      sleepAfterMinutes: 1,
      maxLiveTabs: 1,
      historyRetentionDays: 0
    })
    expect(clean({ sleepAfterMinutes: 2.6 }).sleepAfterMinutes).toBe(3)
  })

  it.each(['boostedSites', 'blockedSites'] as const)('tidies %s', (list) => {
    const sites = [' A.com ', 'www.a.com', 'https://www.a.com/x?y#z', 'b.com:80', 'two words', 'a_b.com', '']
    expect(clean({ [list]: sites })[list]).toEqual(['a.com', 'b.com', 'a_b.com'])
  })

  it('lists a Stack Exchange site once, however it was written', () => {
    const sites = ['cooking.stackexchange.com', 'Cooking', 'https://cooking.stackexchange.com/x', 'a_b', '']
    expect(clean({ stackExchangeSites: sites }).stackExchangeSites).toEqual(['cooking'])
    expect(read({ stackExchangeSites: sites }).stackExchangeSites).toEqual(['cooking'])
  })

  it('keeps at most five Stack Exchange sites, counted after tidying', () => {
    const sites = ['a', 'A', '!', 'b', 'c', 'd', 'e', 'f']
    expect(clean({ stackExchangeSites: sites }).stackExchangeSites).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(clean({ blockedSites: sites }).blockedSites).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
  })
})
