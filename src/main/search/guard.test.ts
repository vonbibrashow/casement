import { beforeEach, describe, expect, it } from 'vitest'
import { isSearchPage, SearchGuard } from './guard'

const PAGE = 'casement://search/?q=bread'
const EVIL = 'https://evil.test/'

let guard: SearchGuard
beforeEach(() => {
  guard = new SearchGuard()
})

describe('isSearchPage', () => {
  it.each([PAGE, 'casement://search', 'CASEMENT://search/?q=a', 'casement:search'])(
    'is true for %s',
    (url) => expect(isSearchPage(url)).toBe(true)
  )

  it.each([EVIL, 'about:blank', '', 'not an address', 'https://evil.test/casement://search/'])(
    'is false for "%s"',
    (url) => expect(isSearchPage(url)).toBe(false)
  )
})

describe('SearchGuard', () => {
  it('lets a results page open another, and be redirected to one', () => {
    expect(guard.allowNavigate(PAGE, 'casement://search/rate')).toBe(true)
    expect(guard.allowRedirect(PAGE)).toBe(true)
  })

  it.each([EVIL, 'about:blank', ''])('refuses a search opened from "%s"', (from) => {
    expect(guard.allowNavigate(from, PAGE)).toBe(false)
    expect(guard.allowRedirect(PAGE)).toBe(false)
  })

  it('refuses a result that redirects back to a search', () => {
    // An earlier search on the page must not leave the permission behind.
    guard.allowNavigate(PAGE, PAGE)

    expect(guard.allowNavigate(PAGE, EVIL)).toBe(true)
    expect(guard.allowRedirect(PAGE)).toBe(false)
  })

  it('refuses a redirect to a search once another navigation has started', () => {
    guard.allowNavigate(PAGE, PAGE)
    guard.navigationStarted()

    expect(guard.allowRedirect(PAGE)).toBe(false)
  })

  it('refuses a redirect to a search before anything else has happened', () => {
    expect(guard.allowRedirect(PAGE)).toBe(false)
  })

  it.each(['http://a.test/', 'https://a.test/'])('always allows a redirect to %s', (to) => {
    expect(guard.allowRedirect(to)).toBe(true)
    guard.allowNavigate(PAGE, PAGE)
    expect(guard.allowRedirect(to)).toBe(true)
  })
})
