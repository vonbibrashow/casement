import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  contents: null as unknown as import('node:events').EventEmitter,
  loaded: [] as string[],
  noted: [] as string[],
  httpsUpgrade: true
}))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class WebContentsView {
    webContents = Object.assign(new EventEmitter(), {
      loadURL: async (url: string) => void fake.loaded.push(url),
      setWindowOpenHandler: () => {},
      getURL: () => 'https://example.com/',
      getTitle: () => '',
      navigationHistory: { canGoBack: () => false, canGoForward: () => false }
    })
    constructor() {
      fake.contents = this.webContents
    }
    setVisible(): void {}
    setBounds(): void {}
  }
  return { WebContentsView }
})
vi.mock('../history', () => ({ recordVisit: async () => {}, updateTitle: async () => {} }))
vi.mock('../security/harden', () => ({ hardenSession: () => {}, isPageNavigationAllowed: () => true }))
vi.mock('../settings', () => ({ getSettings: () => ({ httpsUpgrade: fake.httpsUpgrade }) }))
vi.mock('../privacy/origins', () => ({ noteVisitedOrigin: (url: string) => void fake.noted.push(url) }))

import { Tab } from './Tab'

const REFUSED = -102
const BAD_CERTIFICATE = -202
const fail = (code = REFUSED): void => {
  fake.contents.emit('did-fail-load', {}, code, '', 'https://example.com/', true)
}

let tab: Tab
beforeEach(() => {
  fake.loaded = []
  fake.noted = []
  fake.httpsUpgrade = true
  tab = new Tab('panel-a', 't', { update: () => {}, shortcut: () => {}, focus: () => {} })
  tab.load('http://example.com/')
})

describe('https upgrade fallback', () => {
  it('retries over http when the first load fails', () => {
    fail()
    expect(fake.loaded).toEqual(['https://example.com/', 'http://example.com/'])
  })

  it('does not downgrade once the upgraded page has loaded', () => {
    fake.contents.emit('did-navigate', {}, 'https://example.com/')
    fail()
    expect(fake.loaded).toEqual(['https://example.com/'])
  })
})

describe('an address typed without a scheme', () => {
  beforeEach(() => {
    fake.loaded = []
  })
  const typed = (): void => tab.load('https://example.com', 'http://example.com')

  it('falls back to http when https is refused', () => {
    typed()
    fail()
    expect(fake.loaded).toEqual(['https://example.com', 'http://example.com'])
  })

  it('does not fall back on a certificate error', () => {
    typed()
    fail(BAD_CERTIFICATE)
    expect(fake.loaded).toEqual(['https://example.com'])
  })

  it('does not fall back with Prefer HTTPS off', () => {
    fake.httpsUpgrade = false
    typed()
    fail()
    expect(fake.loaded).toEqual(['https://example.com'])
  })

  it('does not fall back once the page has loaded', () => {
    typed()
    fake.contents.emit('did-navigate', {}, 'https://example.com/')
    fail()
    expect(fake.loaded).toEqual(['https://example.com'])
  })

  it('leaves no fallback behind for a later explicit https address', () => {
    typed()
    tab.load('https://example.com')
    fail()
    expect(fake.loaded).toEqual(['https://example.com', 'https://example.com'])
  })
})

it('still falls back on a certificate error when http was typed', () => {
  fail(BAD_CERTIFICATE)
  expect(fake.loaded).toEqual(['https://example.com/', 'http://example.com/'])
})

it('never downgrades an address typed as https', () => {
  fake.loaded = []
  tab.load('https://example.com')
  fail()
  expect(fake.loaded).toEqual(['https://example.com'])
})

describe('visited origins', () => {
  it('notes page and frame navigations', () => {
    fake.contents.emit('did-navigate', {}, 'https://page.test/')
    fake.contents.emit('did-frame-navigate', {}, 'https://frame.test/', 200, 'OK', false)
    expect(fake.noted).toEqual(['https://page.test/', 'https://frame.test/'])
  })
})
