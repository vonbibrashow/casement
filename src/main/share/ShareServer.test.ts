import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// No port is opened: the server only says that it listens.
vi.mock('node:http', () => ({
  createServer: () =>
    Object.assign(new EventEmitter(), {
      listen: (_port: number, _host: string, done: () => void) => done(),
      close: () => {}
    })
}))

import { ShareServer } from './ShareServer'

let shares: ShareServer
beforeEach(() => {
  shares = new ShareServer(() => null)
})
afterEach(() => shares.disposeAll())

it('lets guests control a panel only while it is shared with control allowed', async () => {
  expect(shares.guestsMayControl('a')).toBe(false)
  await shares.start('a')
  expect(shares.guestsMayControl('a')).toBe(true)
  expect(shares.guestsMayControl('b')).toBe(false)

  shares.setControl('a', false)
  expect(shares.guestsMayControl('a')).toBe(false)
  shares.setControl('a', true)
  expect(shares.guestsMayControl('a')).toBe(true)

  shares.stop('a')
  expect(shares.guestsMayControl('a')).toBe(false)
})
