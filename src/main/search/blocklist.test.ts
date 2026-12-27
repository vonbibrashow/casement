import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { matchesSite, parseBlocklist } from './blocklist'

describe('parseBlocklist', () => {
  it('counts a site once with and without www', () => {
    expect([...parseBlocklist('0.0.0.0 www.a.com\n0.0.0.0 a.com\n')]).toEqual(['a.com'])
  })

  it('ignores comments, blank lines and CRLF', () => {
    const raw = '# a list\r\n\r\n0.0.0.0 A.com\r\n   \r\n# 0.0.0.0 c.com\r\n0.0.0.0 b.com\r\n'
    expect([...parseBlocklist(raw)]).toEqual(['a.com', 'b.com'])
  })

  it('reads the shipped list', () => {
    const raw = readFileSync(new URL('./ai-blocklist.txt', import.meta.url), 'utf8')
    expect(parseBlocklist(raw).size).toBeGreaterThan(1000)
  })
})

describe('matchesSite', () => {
  it('matches the site and its subdomains', () => {
    expect(matchesSite('a.com', ['a.com'])).toBe(true)
    expect(matchesSite('blog.a.com', new Set(['a.com']))).toBe(true)
  })

  it('does not match a longer name or a parent', () => {
    expect(matchesSite('nota.com', ['a.com'])).toBe(false)
    expect(matchesSite('a.com', ['blog.a.com'])).toBe(false)
  })
})
