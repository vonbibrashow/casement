import { expect, it } from 'vitest'
import { siteName } from './host'

it.each([
  ['cooking', 'cooking'],
  [' WWW.A.com ', 'a.com'],
  ['https://www.a.com/x', 'a.com'],
  ['a.com:8080/x', 'a.com'],
  ['es.stackoverflow', 'es.stackoverflow'],
  ['two words', ''],
  ['a_b.com', ''],
  ['c++', ''],
  ['', '']
])('reads %j as %j', (typed, name) => {
  expect(siteName(typed)).toBe(name)
})
