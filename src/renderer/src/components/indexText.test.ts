import { expect, it } from 'vitest'
import type { IndexStatus } from '@shared/types'
import { indexCounts, indexState, offersResume } from './indexText'

const MB = 1024 ** 2
const status = (over: Partial<IndexStatus> = {}): IndexStatus => ({
  feeds: 47_517,
  visited: 5120,
  posts: 61_000,
  bytes: 84.4 * MB,
  pause: null,
  ...over
})

it('counts sites, posts and size', () => {
  expect(indexCounts(status())).toBe('5,120 of 47,517 sites visited. 61,000 posts, 84 MB.')
  expect(indexCounts(status({ visited: 1, posts: 1, bytes: 1000 }))).toBe(
    '1 of 47,517 sites visited. 1 post, under 1 MB.'
  )
})

it('counts nothing before there is a list of sites', () => {
  expect(indexCounts(status({ feeds: 0, visited: 0, posts: 0 }))).toBeNull()
})

it('says what it is doing', () => {
  expect(indexState(status())).toBe('Visiting sites.')
  expect(indexState(status({ feeds: 0 }))).toBe('Getting the list of sites.')
})

it('offers Resume whenever the state says to press it', () => {
  // The setting and the status reach the window one after the other.
  expect(offersResume(false, status({ pause: 'paused' }))).toBe(true)
  expect(offersResume(true, status({ pause: 'not-chosen' }))).toBe(true)
  expect(offersResume(true, null)).toBe(true)
  expect(offersResume(false, status({ pause: 'battery' }))).toBe(false)
  expect(offersResume(false, null)).toBe(false)
})

it('gives the reason when it is not running', () => {
  expect(indexState(status({ pause: 'battery' }))).toMatch(/^Paused on battery\./)
  expect(indexState(status({ pause: 'failed' }))).toMatch(/Restart Fanlight/)
  expect(indexState(status({ pause: 'deleting' }))).toBe('Deleting the index.')
  // A reason comes first, with or without a list.
  expect(indexState(status({ pause: 'paused', feeds: 0 }))).toMatch(/^Paused\./)
})
