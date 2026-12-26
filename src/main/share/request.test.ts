import { describe, expect, it } from 'vitest'
import { parseGuestMessage, parseRequestUrl } from './request'

describe('parseRequestUrl', () => {
  it.each(['//', 'http://', '//:99999'])('rejects %s', (u) => expect(parseRequestUrl(u)).toBeNull())

  it('reads path and query', () => {
    const u = parseRequestUrl('/ws?token=abc')!
    expect([u.pathname, u.searchParams.get('token')]).toEqual(['/ws', 'abc'])
  })
})

describe('parseGuestMessage', () => {
  it.each(['null', '1', '"x"', '[]', '{', ''])('ignores guest message %s', (m) => expect(parseGuestMessage(m)).toBeNull())

  it('accepts an object', () => expect(parseGuestMessage('{"type":"nav"}')).toEqual({ type: 'nav' }))
})
