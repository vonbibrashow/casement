// First, so that nothing below can read the data folder's path before it is set.
import './dataFolder'
import { app, BrowserWindow, Menu, shell, webContents } from 'electron'
import { join } from 'node:path'
import { WorkspaceManager } from './workspace/WorkspaceManager'
import { loadWindowState, trackWindowState } from './windowState'
import { loadRules, runCleanup } from './privacy/cleaner'
import { migrateUserData } from './migrate'
import { getSettings } from './settings'
import { initUpdater, scheduleBackgroundCheck } from './updater'
import { flushHistory, pruneExpired } from './history'
import { pendingWrites } from './atomicWrite'
import { closeEverything, quitHandler } from './quit'
import { registerSearchScheme, searchIndex, startIndex } from './search/install'

// No native menu: our own keymap owns Ctrl+R / Ctrl+W etc. so they act on the
// active tab/panel instead of reloading or closing the chrome window.
Menu.setApplicationMenu(null)

// Here, not in whenReady: Chromium only takes new schemes before the app is ready.
registerSearchScheme()

function createWindow(): void {
  const saved = loadWindowState()
  const win = new BrowserWindow({
    ...(saved ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height } : { width: 1440, height: 900 }),
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#141519',
    title: 'Fanlight',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  // Own the panels for this window.
  new WorkspaceManager(win)
  trackWindowState(win)
  initUpdater(win)
  scheduleBackgroundCheck()

  // Open normal target=_blank links from the chrome UI itself externally.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  // Must run before any session or saved state is touched.
  const migratedFrom = migrateUserData()
  if (migratedFrom) console.log(`[fanlight] migrated profile from "${migratedFrom}"`)
  // Before a window can save a workspace: having none is what marks a new install.
  getSettings()
  createWindow()
  startIndex()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Selective forget-on-exit. Quitting is deferred until the clear finishes,
// otherwise the process can die mid-write and leave data behind.
app.on(
  'before-quit',
  quitHandler({
    closeWindows: () => closeEverything(BrowserWindow.getAllWindows(), () => webContents.getAllWebContents()),
    pendingWrites,
    cleanup: async () => {
      try {
        await runCleanup(await loadRules())
      } finally {
        // Drop expired history and flush pending writes before the process ends.
        await pruneExpired()
        await flushHistory()
      }
    },
    stopIndex: () => searchIndex.stop(),
    quit: () => app.quit()
  })
)
