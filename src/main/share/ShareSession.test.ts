import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import type { WebSocket } from 'ws'
import { describe, expect, it } from 'vitest'
import { ShareSession } from './ShareSession'

/** Just enough of a `ws` socket for a session to admit it. */
const fakeSocket = (): WebSocket =>
  Object.assign(new EventEmitter(), { readyState: 1, send: () => {}, close: () => {} }) as unknown as WebSocket

type SendCommand = (method: string, params?: Record<string, unknown>) => Promise<unknown>

/** Just enough of a WebContents for a session to stream it. */
const stubContents = (sendCommand: SendCommand): WebContents =>
  ({
    isDestroyed: () => false,
    getTitle: () => 'Title',
    getURL: () => 'https://a.test/',
    debugger: { isAttached: () => true, on: () => {}, off: () => {}, sendCommand }
  }) as unknown as WebContents

/** A session with one admitted guest, recording what reaches the debugger. */
function admittedGuest(
  sendCommand?: SendCommand
): { socket: WebSocket; inputs: Array<Record<string, unknown> | undefined> } {
  const inputs: Array<Record<string, unknown> | undefined> = []
  const session = new ShareSession('panel', () => {})
  session.requireApproval = false
  const socket = fakeSocket()
  session.addConnection(socket, '10.0.0.2')
  session.retarget(
    stubContents(
      sendCommand ??
        ((method, params) => {
          if (method.startsWith('Input.')) inputs.push(params)
          return Promise.resolve()
        })
    )
  )
  return { socket, inputs }
}

describe('ShareSession', () => {
  it('ignores a guest message that is not an object', () => {
    const { socket } = admittedGuest()

    expect(() => socket.emit('message', 'null')).not.toThrow()
  })

  it('reads a key that is not a string as empty', () => {
    const { socket, inputs } = admittedGuest()

    expect(() => socket.emit('message', '{"type":"key","action":"down","key":{"toString":1}}')).not.toThrow()
    expect(inputs).toMatchObject([{ key: '', windowsVirtualKeyCode: 0 }])
  })

  it('reads text that is not a string as empty', () => {
    const { socket, inputs } = admittedGuest()

    expect(() => socket.emit('message', '{"type":"text","text":{"toString":1}}')).not.toThrow()
    expect(inputs).toEqual([{ text: '' }])
  })

  it('gives a key named like an object member a numeric key code', () => {
    const { socket, inputs } = admittedGuest()

    socket.emit('message', '{"type":"key","action":"down","key":"constructor"}')

    expect(inputs[0]?.windowsVirtualKeyCode).toBe(0)
  })

  it('contains a debugger command that throws', () => {
    const { socket } = admittedGuest(() => {
      throw new Error('debugger gone')
    })

    expect(() => socket.emit('message', '{"type":"text","text":"a"}')).not.toThrow()
  })
})
