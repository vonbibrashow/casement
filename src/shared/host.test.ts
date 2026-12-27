import { expect, it } from 'vitest'
import { siteName, stackExchangeName } from './host'

it.each([
  ['a.com', 'a.com'],
  [' WWW.A.com ', 'a.com'],
  ['https://www.a.com/x', 'a.com'],
  ['a.com:8080/x', 'a.com'],
  ['my_blog.example.com', 'my_blog.example.com'],
  ['two words', ''],
  ['c++', ''],
  ['', '']
])('reads the site %j as %j', (typed, name) => {
  expect(siteName(typed)).toBe(name)
})

// The names on the right are as the API's own list of sites gives them.
it.each([
  [' Cooking ', 'cooking'],
  ['cooking.stackexchange.com', 'cooking'],
  ['https://cooking.stackexchange.com/questions/1', 'cooking'],
  ['stackoverflow.com', 'stackoverflow'],
  ['es.stackoverflow', 'es.stackoverflow'],
  ['https://es.stackoverflow.com/', 'es.stackoverflow'],
  ['meta.stackoverflow.com', 'meta.stackoverflow'],
  ['mathoverflow.net', 'mathoverflow.net'],
  ['meta', 'meta'],
  ['meta.stackexchange', 'meta'],
  ['meta.stackexchange.com', 'meta'],
  ['cooking.meta', 'cooking.meta'],
  ['cooking.meta.stackexchange.com', 'cooking.meta'],
  ['meta.cooking.stackexchange.com', 'cooking.meta'],
  ['my_site', ''],
  ['two words', ''],
  ['', '']
])('reads the Stack Exchange site %j as %j', (typed, name) => {
  expect(stackExchangeName(typed)).toBe(name)
})
