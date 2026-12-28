import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeEverything, quitHandler, type QuitSteps } from './quit'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const quitEvent = () => ({ preventDefault: vi.fn() })
const never = (): Promise<void> => new Promise(() => {})
const after = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('quitHandler', () => {
  let log: string[]
  // Each step takes a while, so that one not waited for would show in the order.
  const step = (name: string) => async (): Promise<void> => {
    log.push(name)
    await after(10)
    log.push(`${name} done`)
  }
  const steps = (changes: Partial<QuitSteps> = {}): QuitSteps => ({
    closeWindows: step('close'),
    pendingWrites: step('writes'),
    cleanup: step('cleanup'),
    stopIndex: async () => {},
    quit: () => void log.push('quit'),
    ...changes
  })
  beforeEach(() => {
    log = []
  })

  it('closes the windows, waits for saves, cleans up, waits again, then quits once', async () => {
    const event = quitEvent()
    quitHandler(steps())(event)
    expect(event.preventDefault).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(log).toEqual([
      'close',
      'close done',
      'writes',
      'writes done',
      'cleanup',
      'cleanup done',
      'writes',
      'writes done',
      'quit'
    ])
  })

  it('holds back repeated quits without starting again, then lets its own through', async () => {
    const onQuit = quitHandler(steps({ quit: () => (log.push('quit'), onQuit(last)) }))
    const last = quitEvent()
    onQuit(quitEvent())
    // Closing the last window asks to quit again.
    const second = quitEvent()
    onQuit(second)
    await vi.advanceTimersByTimeAsync(25)
    const third = quitEvent()
    onQuit(third)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(second.preventDefault).toHaveBeenCalledOnce()
    expect(third.preventDefault).toHaveBeenCalledOnce()
    expect(last.preventDefault).not.toHaveBeenCalled()
    expect(log.filter((l) => l === 'cleanup')).toHaveLength(1)
    expect(log.filter((l) => l === 'quit')).toHaveLength(1)
  })

  it('stops the index once the windows are gone, and waits for it', async () => {
    const stopIndex = async (): Promise<void> => {
      log.push('index')
      await after(1000)
      log.push('index done')
    }
    quitHandler(steps({ stopIndex }))(quitEvent())
    await vi.advanceTimersByTimeAsync(60_000)
    expect(log.slice(0, 4)).toEqual(['close', 'close done', 'index', 'writes'])
    expect(log.slice(-2)).toEqual(['index done', 'quit'])
  })

  it('still waits for saves and quits when the cleanup rejects', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    quitHandler(steps({ cleanup: () => Promise.reject(new Error('no')) }))(quitEvent())
    await vi.advanceTimersByTimeAsync(100)
    expect(log).toEqual(['close', 'close done', 'writes', 'writes done', 'writes', 'writes done', 'quit'])
    expect(logged).toHaveBeenCalledOnce()
    logged.mockRestore()
  })

  it.each(['closeWindows', 'pendingWrites', 'cleanup', 'stopIndex'])('quits once, 8 seconds in, when %s hangs', async (name) => {
    quitHandler(steps({ [name]: never }))(quitEvent())
    await vi.advanceTimersByTimeAsync(7999)
    expect(log).not.toContain('quit')
    await vi.advanceTimersByTimeAsync(1)
    expect(log.at(-1)).toBe('quit')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(log.filter((l) => l === 'quit')).toHaveLength(1)
  })
})

describe('closeEverything', () => {
  class Fake extends EventEmitter {
    gone = false
    calls: string[] = []
    isDestroyed = (): boolean => this.gone
    end(event: string): void {
      this.gone = true
      this.emit(event)
    }
  }
  class FakeWindow extends Fake {
    constructor(private closes: boolean) {
      super()
    }
    close = (): void => {
      this.calls.push('close')
      if (this.closes) setTimeout(() => this.end('closed'), 20)
    }
    destroy = (): void => {
      this.calls.push('destroy')
      this.end('closed')
    }
  }
  class FakePage extends Fake {
    forcefullyCrashRenderer = (): void => void this.calls.push('crash')
  }
  const run = (windows: FakeWindow[], pages: () => FakePage[]): { done: boolean } => {
    const state = { done: false }
    void closeEverything(windows as never, pages as never).then(() => (state.done = true))
    return state
  }

  it('closes each window normally and waits for its pages to go', async () => {
    const win = new FakeWindow(true)
    const page = new FakePage()
    const state = run([win], () => (page.gone ? [] : [page]))
    await vi.advanceTimersByTimeAsync(100)
    expect(state.done).toBe(false)
    page.end('destroyed')
    await vi.advanceTimersByTimeAsync(0)
    expect(state.done).toBe(true)
    // destroy() would skip the close event that saves the window's position.
    expect(win.calls).toEqual(['close'])
    expect(page.calls).toEqual([])
  })

  it('does not let a stuck window or page hold it up', async () => {
    const win = new FakeWindow(false)
    const page = new FakePage()
    const state = run([win], () => [page])
    await vi.advanceTimersByTimeAsync(3000)
    expect(state.done).toBe(true)
    expect(win.calls).toEqual(['close', 'destroy'])
    expect(page.calls).toEqual(['crash'])
  })

  it('is done at once when nothing is open', async () => {
    const state = run([], () => [])
    await vi.advanceTimersByTimeAsync(0)
    expect(state.done).toBe(true)
  })
})
