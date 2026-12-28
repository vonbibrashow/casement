import type { BrowserWindow, WebContents } from 'electron'

/**
 * Quitting, in order. Kept free of electron imports so it can be tested in plain
 * Node.
 */

const TIME_LIMIT_MS = 8000
// How long a window, and then its pages, get to close before being forced.
const CLOSE_LIMIT_MS = 1500

export interface QuitSteps {
  closeWindows(): Promise<void>
  /** Wait for saves already asked for; must not reject. */
  pendingWrites(): Promise<void>
  cleanup(): Promise<void>
  /** Resolves when its process has gone; must not reject. */
  stopIndex(): Promise<void>
  quit(): void
}

/**
 * The `before-quit` handler: holds quitting back until the steps are done.
 *
 * Pages go first. An open one can write its cookies and storage back after they
 * were cleared, and any title change has the window save all its tabs again,
 * forgotten ones included.
 */
export function quitHandler(steps: QuitSteps): (event: { preventDefault(): void }) => void {
  let state: 'open' | 'closing' | 'ready' = 'open'
  return (event) => {
    if (state === 'ready') return
    event.preventDefault()
    // Closing the last window asks to quit again.
    if (state === 'closing') return
    state = 'closing'
    // So that a stalled step can never trap the app in "quitting".
    const limit = new Promise<void>((resolve) => setTimeout(resolve, TIME_LIMIT_MS))
    void Promise.race([runSteps(steps), limit]).finally(() => {
      state = 'ready'
      steps.quit()
    })
  }
}

async function runSteps(steps: QuitSteps): Promise<void> {
  let indexStopped: Promise<void> | undefined
  try {
    await steps.closeWindows()
    // Not before: only now is it certain that the app quits.
    indexStopped = steps.stopIndex()
    await steps.pendingWrites()
    await steps.cleanup()
  } catch (err) {
    console.error('Quitting did not finish cleaning up', err)
  }
  await steps.pendingWrites()
  await indexStopped
}

/** Close every window, then wait until no page is left that could still write. */
export async function closeEverything(windows: BrowserWindow[], pages: () => WebContents[]): Promise<void> {
  // close(), not destroy(): it lets saves the window has already sent arrive, and
  // it emits the event on which the window's position is saved.
  await Promise.all(
    windows.map((win) => {
      const closed = gone(win, 'closed', () => win.destroy())
      win.close()
      return closed
    })
  )
  // Closing the window closes its pages, but they take a moment to run down.
  await Promise.all(pages().map((page) => gone(page, 'destroyed', () => page.forcefullyCrashRenderer())))
}

/** Resolves when the window or page is gone, or has been forced at the time limit. */
function gone(target: BrowserWindow | WebContents, event: string, force: () => void): Promise<void> {
  if (target.isDestroyed()) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        force()
      } catch {
        /* it went by itself just now */
      }
      resolve()
    }, CLOSE_LIMIT_MS)
    ;(target as NodeJS.EventEmitter).once(event, () => {
      clearTimeout(timer)
      resolve()
    })
  })
}
