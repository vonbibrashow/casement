import { app, ipcMain, screen, type BrowserWindow } from 'electron'
import { Panel } from './Panel'
import { loadApp, saveApp } from './persistence'
import { httpFallbackFor, normalizeUrl } from './urls'
import { moveWindowToDisplay } from '../windowState'
import { exportApp, importApp } from './sync'
import { ShareServer } from '../share/ShareServer'
import { loadRules, saveRules, runCleanup, previewCleanup } from '../privacy/cleaner'
import { loadLicenses, openChromiumLicenses } from '../licenses'
import { checkForUpdates, getUpdateStatus, installUpdate } from '../updater'
import { panelChromeMenu, railMenu, toolbarMenu, workspaceMenu } from '../menus'
import {
  cancelAllPermissionPrompts,
  forgetAllSitePermissions,
  forgetSitePermission,
  listSitePermissions,
  resolvePermission,
  setPromptWindow
} from '../security/permissions'
import { deleteIndex, searchIndex, setGuestCheck } from '../search/install'
import { getSettings, setSettings, searchUrlFor } from '../settings'
import { clearHistory, historyCount, listHistory, removeEntry } from '../history'
import { IPC } from '@shared/ipc'
import type { AppSettings, AppState, GatedPermission, PanelBounds, PrivacyRules, TabUpdate } from '@shared/types'
import type { CommandId } from '@shared/keymap'

/**
 * Owns every native panel/tab for a window and brokers all IPC between the React
 * chrome and Chromium. The renderer is the source of truth for layout + tabs;
 * this manager materialises them as `WebContentsView`s and positions them.
 */
export class WorkspaceManager {
  private panels = new Map<string, Panel>()
  private shares = new ShareServer((panelId) => this.panels.get(panelId)?.activeWebContents() ?? null)

  constructor(private window: BrowserWindow) {
    this.registerIpc()
    this.shares.onChange(() => this.emit(IPC.shareUpdate, this.shares.list()))
    searchIndex.onStatus((status) => this.emit(IPC.indexStatus, status))
    setGuestCheck((partition) => this.shares.guestsMayControl(partition.replace('persist:panel-', '')))
    // Permission prompts are rendered by this window's chrome.
    setPromptWindow(window)
    window.on('closed', () => {
      cancelAllPermissionPrompts()
      this.disposeAll()
    })
  }

  private emit(channel: string, ...args: unknown[]): void {
    if (!this.window.isDestroyed()) this.window.webContents.send(channel, ...args)
  }

  private get(panelId: string): Panel | undefined {
    return this.panels.get(panelId)
  }

  private ensurePanel(panelId: string): Panel {
    let panel = this.panels.get(panelId)
    if (!panel) {
      panel = new Panel(panelId, this.window, {
        update: (u: TabUpdate) => {
          this.emit(IPC.tabUpdate, u)
          // Keep guests' title/URL in sync with the shared page.
          if ((u.url || u.title) && this.shares.isShared(u.panelId)) this.shares.notifyNavigation(u.panelId)
        },
        shortcut: (command: CommandId, id: string) => this.emit(IPC.shortcut, command, id),
        focus: (id: string) => this.emit(IPC.panelFocused, id)
      })
      this.panels.set(panelId, panel)
    }
    return panel
  }

  private destroyPanel(panelId: string): void {
    const panel = this.panels.get(panelId)
    if (!panel) return
    try {
      // A panel that no longer exists must never stay shared.
      this.shares.stop(panelId)
      panel.destroy()
    } catch {
      /* keep tearing the rest down */
    }
    this.panels.delete(panelId)
  }

  /**
   * Runs from the window's `closed` event, so nothing here may throw: an
   * exception would break the shutdown chain and the app would never quit.
   */
  private disposeAll(): void {
    try {
      this.shares.disposeAll()
    } catch {
      /* ignore */
    }
    for (const id of [...this.panels.keys()]) this.destroyPanel(id)
  }

  private registerIpc(): void {
    ipcMain.handle(IPC.panelEnsure, (_e, panelId: string) => void this.ensurePanel(panelId))
    ipcMain.handle(IPC.panelDestroy, (_e, panelId: string) => this.destroyPanel(panelId))
    ipcMain.handle(IPC.panelSetBounds, (_e, panelId: string, bounds: PanelBounds) => this.get(panelId)?.setBounds(bounds))
    ipcMain.handle(IPC.panelSetVisible, (_e, panelId: string, visible: boolean) => this.get(panelId)?.setVisible(visible))
    ipcMain.handle(IPC.panelFocus, (_e, panelId: string) => this.get(panelId)?.focus())
    ipcMain.handle(IPC.chromeFocus, () => {
      if (!this.window.isDestroyed()) this.window.webContents.focus()
    })
    ipcMain.handle(IPC.displayMove, (_e, direction: 'next' | 'prev') => moveWindowToDisplay(this.window, direction))
    ipcMain.handle(IPC.displayInfo, () => screen.getAllDisplays().length)

    ipcMain.handle(IPC.tabCreate, (_e, panelId: string, tabId: string, input: string) => {
      const url = normalizeUrl(input, searchUrlFor)
      this.ensurePanel(panelId).createTab(tabId, url, httpFallbackFor(input, url))
    })
    ipcMain.handle(IPC.tabDestroy, (_e, panelId: string, tabId: string) => this.get(panelId)?.destroyTab(tabId))
    ipcMain.handle(IPC.tabActivate, (_e, panelId: string, tabId: string) => {
      this.get(panelId)?.activateTab(tabId)
      // A live share follows the panel's active tab.
      this.shares.retarget(panelId)
    })
    ipcMain.handle(IPC.tabNavigate, (_e, panelId: string, tabId: string, input: string) => {
      const url = normalizeUrl(input, searchUrlFor)
      this.get(panelId)?.navigate(tabId, url, httpFallbackFor(input, url))
    })
    ipcMain.handle(IPC.tabBack, (_e, panelId: string, tabId: string) => this.get(panelId)?.back(tabId))
    ipcMain.handle(IPC.tabForward, (_e, panelId: string, tabId: string) => this.get(panelId)?.forward(tabId))
    ipcMain.handle(IPC.tabReload, (_e, panelId: string, tabId: string) => this.get(panelId)?.reload(tabId))
    ipcMain.handle(IPC.tabStop, (_e, panelId: string, tabId: string) => this.get(panelId)?.stop(tabId))
    ipcMain.handle(IPC.tabDevtools, (_e, panelId: string, tabId: string) => this.get(panelId)?.toggleDevTools(tabId))

    ipcMain.handle(IPC.appLoad, () => loadApp())
    ipcMain.handle(IPC.appSave, async (_e, state: AppState) => {
      try {
        await saveApp(state)
        return { ok: true }
      } catch (err) {
        // Disk full, permissions, a locked file — the renderer surfaces this
        // rather than the indicator staying reassuringly green.
        return { ok: false, error: err instanceof Error ? err.message : 'Save failed' }
      }
    })
    ipcMain.handle(IPC.appExport, (_e, state: AppState) => exportApp(this.window, state))
    ipcMain.handle(IPC.appImport, () => importApp(this.window))

    ipcMain.handle(IPC.shareStart, (_e, panelId: string) => this.shares.start(panelId))
    ipcMain.handle(IPC.shareStop, (_e, panelId: string) => this.shares.stop(panelId))
    ipcMain.handle(IPC.shareSetControl, (_e, panelId: string, allow: boolean) => this.shares.setControl(panelId, allow))
    ipcMain.handle(IPC.shareKick, (_e, panelId: string, clientId: string) => this.shares.kick(panelId, clientId))
    ipcMain.handle(IPC.shareApprove, (_e, panelId: string, requestId: string) => this.shares.approve(panelId, requestId))
    ipcMain.handle(IPC.shareDeny, (_e, panelId: string, requestId: string) => this.shares.deny(panelId, requestId))
    ipcMain.handle(IPC.shareSetApproval, (_e, panelId: string, require: boolean) =>
      this.shares.setRequireApproval(panelId, require)
    )
    ipcMain.handle(IPC.shareTunnelStart, () => this.shares.startTunnel())
    ipcMain.handle(IPC.shareTunnelStop, () => this.shares.stopTunnel())
    ipcMain.handle(IPC.shareList, () => this.shares.list())

    ipcMain.handle(IPC.privacyGet, () => loadRules())
    ipcMain.handle(IPC.privacySet, (_e, rules: PrivacyRules) => saveRules(rules))
    ipcMain.handle(IPC.privacyPreview, (_e, rules: PrivacyRules) => previewCleanup(rules))
    // "Clear now" runs the same path as exit, but forced on regardless of the
    // master switch — the user just asked for it explicitly.
    ipcMain.handle(IPC.privacyClearNow, (_e, rules: PrivacyRules) => runCleanup({ ...rules, enabled: true }))

    ipcMain.handle(IPC.settingsGet, () => getSettings())
    ipcMain.handle(IPC.settingsSet, (_e, next: Partial<AppSettings>) => setSettings(next))
    ipcMain.handle(IPC.indexGet, () => searchIndex.status())
    ipcMain.handle(IPC.indexDelete, () => deleteIndex())
    ipcMain.handle(IPC.historyList, (_e, query: string, limit?: number) => listHistory(query, limit))
    ipcMain.handle(IPC.historyClear, () => clearHistory())
    ipcMain.handle(IPC.historyRemove, (_e, id: string) => removeEntry(id))
    ipcMain.handle(IPC.historyCount, () => historyCount())

    ipcMain.handle(
      IPC.permissionRespond,
      (_e, id: string, granted: boolean, remember: boolean, origin: string, kind: GatedPermission) =>
        resolvePermission(id, granted, remember, origin, kind)
    )
    ipcMain.handle(IPC.menuPanelChrome, (_e, pinned: boolean, canClose: boolean) =>
      panelChromeMenu(this.window, pinned, canClose)
    )
    ipcMain.handle(IPC.menuToolbar, (_e, pinned: boolean) => toolbarMenu(this.window, pinned))
    ipcMain.handle(IPC.menuRail, (_e, pinned: boolean) => railMenu(this.window, pinned))
    ipcMain.handle(
      IPC.menuWorkspaces,
      (
        _e,
        workspaces: Array<{ id: string; name: string; icon: string }>,
        activeId: string,
        templates: Array<{ id: string; name: string }>
      ) => workspaceMenu(this.window, workspaces, activeId, templates)
    )

    ipcMain.handle(IPC.permissionList, () => listSitePermissions())
    ipcMain.handle(IPC.permissionForget, (_e, origin: string, kind: GatedPermission) => forgetSitePermission(origin, kind))
    ipcMain.handle(IPC.permissionForgetAll, () => forgetAllSitePermissions())

    ipcMain.handle(IPC.licensesGet, () => loadLicenses())
    ipcMain.handle(IPC.licensesOpenChromium, () => openChromiumLicenses())
    ipcMain.handle(IPC.appVersion, () => app.getVersion())

    ipcMain.handle(IPC.updateCheck, () => checkForUpdates())
    ipcMain.handle(IPC.updateInstall, () => installUpdate())
    ipcMain.handle(IPC.updateGet, () => getUpdateStatus())
  }
}
