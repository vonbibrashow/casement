import { runInNewContext } from 'node:vm'
import { beforeEach, describe, expect, it } from 'vitest'
import { clientPage } from './clientPage'

type Listener = (e: object) => void

// The guest page is a string, so its input handling is exercised by running the
// real script against a stand-in DOM. The canvas is 100 by 100 at the origin.
function loadPage(): { fire: (type: string, event: object) => void; lastSent: () => unknown } {
  const script = /<script>([\s\S]*)<\/script>/.exec(clientPage('token'))![1]
  const canvasListeners = new Map<string, Listener>()
  const sent: string[] = []

  const element = (): object => ({ style: {}, addEventListener: () => {}, focus: () => {} })
  const canvas = {
    ...element(),
    getContext: () => ({ drawImage: () => {} }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    addEventListener: (type: string, listener: Listener) => canvasListeners.set(type, listener)
  }

  runInNewContext(script, {
    document: { getElementById: (id: string) => (id === 'screen' ? canvas : element()) },
    window: { addEventListener: () => {} },
    WebSocket: class {
      readyState = 1
      send(data: string): void {
        sent.push(data)
      }
    },
    Image: class {},
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    location: { protocol: 'http:', host: 'localhost' }
  })

  return {
    fire: (type, event) => canvasListeners.get(type)!({ preventDefault: () => {}, ...event }),
    lastSent: () => JSON.parse(sent[sent.length - 1])
  }
}

describe('guest page scrolling', () => {
  let page: ReturnType<typeof loadPage>
  beforeEach(() => {
    page = loadPage()
  })

  it('scrolls down when the wheel rolls down', () => {
    page.fire('wheel', { deltaX: 0, deltaY: 100, clientX: 50, clientY: 50 })
    expect(page.lastSent()).toMatchObject({ type: 'wheel', deltaY: 100 })
  })

  it('scrolls down when a finger moves up', () => {
    page.fire('touchstart', { touches: [{ clientX: 50, clientY: 80 }] })
    page.fire('touchmove', { touches: [{ clientX: 50, clientY: 30 }] })
    expect(page.lastSent()).toMatchObject({ type: 'wheel', deltaY: 50 })
  })
})
