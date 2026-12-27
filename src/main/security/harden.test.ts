import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

type Listener = (
  details: { url: string; resourceType: string },
  callback: (response: { cancel?: boolean }) => void
) => void

const fake = vi.hoisted(() => ({
  urls: [] as string[],
  listener: null as unknown as Listener,
  blockTrackers: true
}))

vi.mock('electron', () => ({
  session: {
    fromPartition: () => ({
      webRequest: {
        onBeforeRequest: (filter: { urls: string[] }, listener: Listener) => {
          fake.urls = filter.urls
          fake.listener = listener
        }
      },
      setPermissionRequestHandler: () => {},
      setPermissionCheckHandler: () => {},
      setDevicePermissionHandler: () => {}
    })
  }
}))
vi.mock('../search/install', () => ({ installSearch: () => {} }))
vi.mock('../settings', () => ({ getSettings: () => ({ blockTrackers: fake.blockTrackers }) }))
vi.mock('./permissions', () => ({ decide: async () => false, decideSync: () => false }))

import { hardenSession } from './harden'

const SEARCH = 'casement://search/?q=bread'
const TRACKER = 'https://www.google-analytics.com/collect'

const cancels = (url: string, resourceType: string): boolean => {
  const callback = vi.fn<Parameters<Listener>[1]>()
  fake.listener({ url, resourceType }, callback)
  expect(callback).toHaveBeenCalledTimes(1)
  return callback.mock.calls[0][0].cancel === true
}

beforeAll(() => hardenSession('persist:panel-a'))
beforeEach(() => {
  fake.blockTrackers = true
})

it('sees requests for the search page, which <all_urls> leaves out', () => {
  expect(fake.urls).toEqual(expect.arrayContaining(['<all_urls>', 'casement://*/*']))
})

describe.each([true, false])('with tracker blocking %s', (blockTrackers) => {
  beforeEach(() => {
    fake.blockTrackers = blockTrackers
  })

  it.each(['image', 'subFrame', 'script', 'xhr'])('cancels a search requested as %s', (type) => {
    expect(cancels(SEARCH, type)).toBe(true)
  })

  it('lets the search page open as a whole page', () => {
    expect(cancels(SEARCH, 'mainFrame')).toBe(false)
  })

  it('cancels a tracker on a page only when asked to', () => {
    expect(cancels(TRACKER, 'script')).toBe(blockTrackers)
    expect(cancels(TRACKER, 'mainFrame')).toBe(false)
    expect(cancels('https://example.com/app.js', 'script')).toBe(false)
  })
})
