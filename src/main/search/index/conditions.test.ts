import { expect, it } from 'vitest'
import { mayIndex } from './conditions'

const CLEAR = { engine: 'casement', paused: false, onBattery: false, proxied: false } as const

it('may run when nothing stands in the way', () => {
  expect(mayIndex(CLEAR)).toBeNull()
})

it.each(['google', 'duckduckgo', 'bing'] as const)('stays off with %s as the search engine', (engine) => {
  expect(mayIndex({ ...CLEAR, engine })).toBe('not-chosen')
})

it('gives the first reason that applies', () => {
  const now = { engine: 'google', paused: true, onBattery: true, proxied: true } as const
  expect(mayIndex(now)).toBe('not-chosen')
  expect(mayIndex({ ...now, engine: 'casement' })).toBe('paused')
  expect(mayIndex({ ...now, engine: 'casement', paused: false })).toBe('proxy')
  expect(mayIndex({ ...CLEAR, onBattery: true })).toBe('battery')
})
