import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  contents: null as unknown as import('node:events').EventEmitter,
  loaded: [] as string[],
  noted: [] as string[],
  httpsUpgrade: true,
  url: '',
  committed: '',
  disposed: false,
  openWindow: null as unknown as (details: { url: string }) => unknown
}))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class WebContentsView {
    webContents = Object.assign(new EventEmitter(), {
      loadURL: async (url: string) => void fake.loaded.push(url),
      setWindowOpenHandler: (handler: typeof fake.openWindow) => void (fake.openWindow = handler),
      getURL: () => fake.url,
      mainFrame: {
        get url() {
          if (fake.disposed) throw new Error('Render frame was disposed')
          return fake.committed
        }
      },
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
vi.mock('../security/harden', async () => ({
  hardenSession: () => {},
  isPageNavigationAllowed: (await import('../security/navigation')).isPageNavigationAllowed
}))
vi.mock('../settings', () => ({ getSettings: () => ({ httpsUpgrade: fake.httpsUpgrade }) }))
vi.mock('../privacy/origins', () => ({ noteVisitedOrigin: (url: string) => void fake.noted.push(url) }))

import { Tab } from './Tab'

const REFUSED = -102
const BAD_CERTIFICATE = -202
const fail = (code = REFUSED): void => {
  fake.contents.emit('did-fail-load', {}, code, '', 'https://example.com/', true)
}

/** A page has loaded in the tab. */
const shows = (url: string): void => {
  fake.url = url
  fake.committed = url
}

let tab: Tab
beforeEach(() => {
  fake.loaded = []
  fake.noted = []
  fake.httpsUpgrade = true
  fake.disposed = false
  shows('https://example.com/')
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

describe('the search page', () => {
  const SEARCH = 'casement://search/?q=bread'
  const EVIL = 'https://evil.test/'

  /** Whether the tab lets through an event it could prevent. */
  const allows = (name: string, url: string, isMainFrame = true): boolean => {
    const preventDefault = vi.fn()
    fake.contents.emit(name, { url, isMainFrame, preventDefault }, url)
    return preventDefault.mock.calls.length === 0
  }
  const navigationStarts = (url: string): void => {
    fake.contents.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false })
  }
  /** What Chromium reports, in its order, when a page opens an address itself. */
  const pageOpens = (url: string): boolean => {
    navigationStarts(url)
    const frame = allows('will-frame-navigate', url)
    return allows('will-navigate', url) && frame
  }

  it.each([EVIL, 'about:blank'])('cannot be opened from %s', (from) => {
    shows(from)
    expect(allows('will-navigate', SEARCH)).toBe(false)
    expect(allows('will-frame-navigate', SEARCH)).toBe(false)
    expect(allows('will-redirect', SEARCH)).toBe(false)
  })

  it('cannot be opened by the old page while a typed search is loading', () => {
    shows(EVIL)
    // The address of the load under way, which has replaced nothing yet.
    fake.url = SEARCH
    expect(pageOpens('casement://search/?q=chosen+by+the+page')).toBe(false)
    expect(allows('will-redirect', SEARCH)).toBe(false)
  })

  it('cannot be opened from a page that has gone', () => {
    shows(SEARCH)
    fake.disposed = true
    expect(pageOpens(SEARCH)).toBe(false)
    expect(pageOpens(EVIL)).toBe(true)
  })

  it('can be opened from itself, also through a redirect', () => {
    shows(SEARCH)
    expect(pageOpens('casement://search/rate')).toBe(true)
    expect(allows('will-redirect', SEARCH)).toBe(true)
  })

  it('can open its results, which cannot redirect back to a search', () => {
    shows(SEARCH)
    expect(pageOpens(EVIL)).toBe(true)
    expect(allows('will-redirect', 'https://www.evil.test/')).toBe(true)
    expect(allows('will-redirect', SEARCH)).toBe(false)
  })

  it('still cannot open other schemes', () => {
    shows(SEARCH)
    expect(pageOpens('file:///C:/secret.txt')).toBe(false)
  })

  it('cannot be opened in a frame, whatever page the frame is in', () => {
    shows(SEARCH)
    pageOpens(SEARCH)
    expect(allows('will-frame-navigate', SEARCH, false)).toBe(false)
    expect(allows('will-redirect', SEARCH, false)).toBe(false)
  })

  it.each([EVIL, SEARCH])('cannot be opened by window.open from %s', (from) => {
    fake.loaded = []
    shows(from)
    expect(fake.openWindow({ url: SEARCH })).toEqual({ action: 'deny' })
    expect(fake.loaded).toEqual([])
  })

  it('cannot be reached through a redirect of an address the app loads', () => {
    shows(SEARCH)
    pageOpens(SEARCH)
    tab.load(EVIL)
    expect(allows('will-redirect', SEARCH)).toBe(false)
  })

  it('cannot be reached through a redirect of a page the user goes back to', () => {
    shows(SEARCH)
    pageOpens(SEARCH)
    // Going back reports no will-navigate, only that a navigation started.
    navigationStarts(EVIL)
    expect(allows('will-redirect', SEARCH)).toBe(false)
  })
})
