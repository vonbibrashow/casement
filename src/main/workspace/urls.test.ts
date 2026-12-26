import { describe, expect, it } from 'vitest'
import { httpFallbackFor, isLocalHost, normalizeUrl, shouldFallBack, upgradeToHttps } from './urls'

const search = (q: string): string => `SEARCH:${q}`

describe('normalizeUrl', () => {
  it.each([
    ['localhost', 'http://localhost'],
    ['localhost:3000', 'http://localhost:3000'],
    ['localhost:3000/a?b=1', 'http://localhost:3000/a?b=1'],
    ['127.0.0.1:8080', 'http://127.0.0.1:8080'],
    ['192.168.1.1', 'http://192.168.1.1'],
    ['[::1]:3000', 'http://[::1]:3000'],
    ['example.com', 'https://example.com'],
    ['8.8.8.8', 'https://8.8.8.8'],
    ['https://a.test/x', 'https://a.test/x'],
    ['about:blank', 'about:blank'],
    ['', 'about:blank'],
    ['localhost not working', 'SEARCH:localhost not working'],
    ['sourdough', 'SEARCH:sourdough']
  ])('normalizes %s', (input, out) => expect(normalizeUrl(input, search)).toBe(out))
})

describe('httpFallbackFor', () => {
  it.each([
    ['site.com', 'http://site.com'],
    [' site.com:8080/a?b=1 ', 'http://site.com:8080/a?b=1'],
    ['https://site.com', null],
    ['HTTPS://site.com', null],
    ['http://site.com', null],
    ['localhost:3000', null],
    ['about:blank', null],
    ['', null],
    ['two words.com', null],
    ['sourdough', null]
  ])('%s gives %s', (input, out) => expect(httpFallbackFor(input, normalizeUrl(input, search))).toBe(out))
})

describe('isLocalHost', () => {
  it.each([
    'localhost',
    'app.localhost',
    'nas.local',
    '127.0.0.1',
    '10.0.0.5',
    '172.16.0.1',
    '172.20.0.5',
    '172.31.9.9',
    '192.168.0.2',
    '[::1]'
  ])('%s is local', (h) => expect(isLocalHost(h)).toBe(true))

  it.each(['10news.com', '100.24.1.1', '1078.com', '172.32.0.1', '172.15.0.1', '192x168.com'])('%s is not local', (h) =>
    expect(isLocalHost(h)).toBe(false)
  )
})

describe('upgradeToHttps', () => {
  it('upgrades public http only', () => {
    expect(upgradeToHttps('http://example.com')).toBe('https://example.com/')
    expect(upgradeToHttps('http://example.com:8080/x')).toBe('https://example.com:8080/x')
    expect(upgradeToHttps('http://172.20.0.5/')).toBeNull()
    expect(upgradeToHttps('https://example.com/')).toBeNull()
    expect(upgradeToHttps('http://')).toBeNull()
  })
})

describe('shouldFallBack', () => {
  it('falls back when https cannot connect', () => {
    expect(shouldFallBack(-102, 'https://a.test/', 'https://a.test')).toBe(true) // refused, no slash
    expect(shouldFallBack(-107, 'https://a.test:8080/', 'https://a.test:8080/')).toBe(true)
    expect(shouldFallBack(-3, 'https://a.test/', 'https://a.test/')).toBe(false) // aborted
    expect(shouldFallBack(-102, 'https://b.test/', 'https://a.test/')).toBe(false)
  })

  it('accepts a certificate error only when http was asked for', () => {
    for (const code of [-200, -201, -202]) {
      expect(shouldFallBack(code, 'https://a.test/', 'https://a.test/')).toBe(true)
      expect(shouldFallBack(code, 'https://a.test/', 'https://a.test/', false)).toBe(false)
    }
    expect(shouldFallBack(-107, 'https://a.test/', 'https://a.test/', false)).toBe(true)
  })
})
