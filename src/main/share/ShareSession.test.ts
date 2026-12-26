import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import type { WebSocket } from 'ws'
import { describe, expect, it } from 'vitest'
import { ShareSession } from './ShareSession'

/** Just enough of a `ws` socket for a session to admit it. */
const fakeSocket = (): WebSocket =>
  Object.assign(new EventEmitter(), { readyState: 1, send: () => {}, close: () => {} }) as unknown as WebSocket

/** Just enough of a WebContents for a session to stream it. */
const stubContents = (): WebContents =>
  ({
    isDestroyed: () => false,
    getTitle: () => 'Title',
    getURL: () => 'https://a.test/',
    debugger: {
      isAttached: () => true,
      on: () => {},
      off: () => {},
      sendCommand: () => Promise.resolve()
    }
  }) as unknown as WebContents

describe('ShareSession', () => {
  it('ignores a guest message that is not an object', () => {
    const session = new ShareSession('panel', () => {})
    session.requireApproval = false
    const socket = fakeSocket()
    session.addConnection(socket, '10.0.0.2')
    session.retarget(stubContents())

    expect(() => socket.emit('message', 'null')).not.toThrow()
  })
})
