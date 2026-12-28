// Canonical IPC channel names + the shape of the API the preload bridge exposes
// on `window.workspace`. Keeping these in one shared module means main, preload
// and renderer can never drift out of sync.

import type {
  AppSettings,
  AppState,
  CleanupReport,
  GatedPermission,
  HistoryEntry,
  IndexStatus,
  LicenseManifest,
  PermissionRequest,
  SitePermission,
  PanelBounds,
  PrivacyPreview,
  PrivacyRules,
  SaveResult,
  ShareInfo,
  TabUpdate,
  UpdateStatus,
  WorkspaceMeta
} from './types'
import type { CommandId } from './keymap'

export const IPC = {
  // renderer → main (invoke)
  panelEnsure: 'panel:ensure',
  panelDestroy: 'panel:destroy',
  panelSetBounds: 'panel:set-bounds',
  panelSetVisible: 'panel:set-visible',
  panelFocus: 'panel:focus',
  chromeFocus: 'chrome:focus',
  displayMove: 'display:move',
  displayInfo: 'display:info',
  tabCreate: 'tab:create',
  tabDestroy: 'tab:destroy',
  tabActivate: 'tab:activate',
  tabNavigate: 'tab:navigate',
  tabBack: 'tab:back',
  tabForward: 'tab:forward',
  tabReload: 'tab:reload',
  tabStop: 'tab:stop',
  tabDevtools: 'tab:devtools',
  appLoad: 'app:load',
  appSave: 'app:save',
  appExport: 'app:export',
  appImport: 'app:import',
  shareStart: 'share:start',
  shareStop: 'share:stop',
  shareSetControl: 'share:set-control',
  shareList: 'share:list',
  shareKick: 'share:kick',
  shareApprove: 'share:approve',
  shareDeny: 'share:deny',
  shareSetApproval: 'share:set-approval',
  shareTunnelStart: 'share:tunnel-start',
  shareTunnelStop: 'share:tunnel-stop',
  privacyGet: 'privacy:get',
  privacySet: 'privacy:set',
  privacyClearNow: 'privacy:clear-now',
  privacyPreview: 'privacy:preview',
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  indexGet: 'index:get',
  indexDelete: 'index:delete',
  historyList: 'history:list',
  historyClear: 'history:clear',
  historyRemove: 'history:remove',
  historyCount: 'history:count',
  menuPanelChrome: 'menu:panel-chrome',
  menuToolbar: 'menu:toolbar',
  menuRail: 'menu:rail',
  menuWorkspaces: 'menu:workspaces',
  permissionRespond: 'permission:respond',
  permissionList: 'permission:list',
  permissionForget: 'permission:forget',
  permissionForgetAll: 'permission:forget-all',
  licensesGet: 'licenses:get',
  licensesOpenChromium: 'licenses:open-chromium',
  appVersion: 'app:version',
  updateCheck: 'update:check',
  updateInstall: 'update:install',
  updateGet: 'update:get',
  updateStatus: 'update:status',
  // main → renderer (send)
  tabUpdate: 'tab:update',
  shortcut: 'shortcut',
  panelFocused: 'panel:focused',
  shareUpdate: 'share:update',
  indexStatus: 'index:status',
  permissionRequest: 'permission:request'
} as const

/** The typed bridge surface available in the renderer as `window.workspace`. */
export interface WorkspaceApi {
  ensurePanel(panelId: string): Promise<void>
  destroyPanel(panelId: string): Promise<void>
  setPanelBounds(panelId: string, bounds: PanelBounds): Promise<void>
  setPanelVisible(panelId: string, visible: boolean): Promise<void>
  focusPanel(panelId: string): Promise<void>
  /** Move keyboard focus back to the chrome (e.g. when opening the palette). */
  focusChrome(): Promise<void>
  /** Move the app window to the next/previous display. Returns display count. */
  moveToDisplay(direction: 'next' | 'prev'): Promise<number>
  /** How many displays are currently attached. */
  displayCount(): Promise<number>
  createTab(panelId: string, tabId: string, url: string): Promise<void>
  destroyTab(panelId: string, tabId: string): Promise<void>
  activateTab(panelId: string, tabId: string): Promise<void>
  navigate(panelId: string, tabId: string, url: string): Promise<void>
  back(panelId: string, tabId: string): Promise<void>
  forward(panelId: string, tabId: string): Promise<void>
  reload(panelId: string, tabId: string): Promise<void>
  stop(panelId: string, tabId: string): Promise<void>
  toggleDevTools(panelId: string, tabId: string): Promise<void>
  loadApp(): Promise<AppState | null>
  saveApp(state: AppState): Promise<SaveResult>
  /** Export all workspaces to a user-chosen file. Resolves true if saved. */
  exportApp(state: AppState): Promise<boolean>
  /** Import workspaces from a user-chosen file (migrated if older format). */
  importApp(): Promise<AppState | null>
  onTabUpdate(cb: (update: TabUpdate) => void): () => void
  /** A shortcut fired inside a panel's web content (page had focus). */
  onShortcut(cb: (command: CommandId, panelId: string) => void): () => void
  /** A panel's web content gained focus (e.g. user clicked into a page). */
  onPanelFocused(cb: (panelId: string) => void): () => void

  // --- panel sharing ---
  /** Start sharing a panel; resolves with the live share (URLs + token). */
  startShare(panelId: string): Promise<ShareInfo | null>
  stopShare(panelId: string): Promise<void>
  setShareControl(panelId: string, allowControl: boolean): Promise<void>
  /** Disconnect one connected guest. */
  kickShareClient(panelId: string, clientId: string): Promise<void>
  /** Admit a guest waiting in the approval queue. */
  approveShareGuest(panelId: string, requestId: string): Promise<void>
  denyShareGuest(panelId: string, requestId: string): Promise<void>
  setShareApproval(panelId: string, requireApproval: boolean): Promise<void>
  /** Expose shares to the internet via a tunnel (opt-in). */
  startShareTunnel(): Promise<void>
  stopShareTunnel(): Promise<void>
  listShares(): Promise<ShareInfo[]>
  /** Fires whenever a share starts/stops or a guest connects/disconnects. */
  onShareUpdate(cb: (shares: ShareInfo[]) => void): () => void

  // --- selective forget-on-exit ---
  getPrivacyRules(): Promise<PrivacyRules>
  setPrivacyRules(rules: PrivacyRules): Promise<void>
  /** Dry run — which saved hosts the rules would forget vs keep. */
  previewPrivacy(rules: PrivacyRules): Promise<PrivacyPreview>
  /** Run the clear immediately instead of waiting for exit. */
  clearNow(rules: PrivacyRules): Promise<CleanupReport>

  // --- settings ---
  getSettings(): Promise<AppSettings>
  /** Persists a partial update and resolves with the merged result. */
  setSettings(next: Partial<AppSettings>): Promise<AppSettings>

  // --- the search index ---
  getIndexStatus(): Promise<IndexStatus>
  onIndexStatus(cb: (status: IndexStatus) => void): () => void
  /** Pauses the index too, also when deleting fails and this rejects. */
  deleteIndex(): Promise<void>

  // --- browsing history ---
  listHistory(query: string, limit?: number): Promise<HistoryEntry[]>
  clearHistory(): Promise<void>
  removeHistoryEntry(id: string): Promise<void>
  historyCount(): Promise<number>

  // --- context menus ---
  /** Native right-click menu for a panel's chrome bar. Resolves with the
   *  chosen action id, or null if dismissed. */
  showPanelChromeMenu(pinned: boolean, canClose: boolean): Promise<string | null>
  showToolbarMenu(pinned: boolean): Promise<string | null>
  showRailMenu(pinned: boolean): Promise<string | null>
  /** Workspace switcher menu for the top bar; built from the live lists. */
  showWorkspaceMenu(
    workspaces: WorkspaceMeta[],
    activeId: string,
    templates: Array<{ id: string; name: string }>
  ): Promise<string | null>

  // --- site permissions ---
  /** Fires when a site asks for something the user has to decide. */
  onPermissionRequest(cb: (req: PermissionRequest) => void): () => void
  respondToPermission(id: string, granted: boolean, remember: boolean, origin: string, kind: GatedPermission): Promise<void>
  listSitePermissions(): Promise<SitePermission[]>
  forgetSitePermission(origin: string, kind: GatedPermission): Promise<void>
  forgetAllSitePermissions(): Promise<void>

  // --- attribution ---
  getLicenses(): Promise<LicenseManifest | null>
  /** Opens Chromium's bundled licence file in the system viewer. */
  openChromiumLicenses(): Promise<boolean>
  getAppVersion(): Promise<string>

  // --- updates ---
  checkForUpdates(): Promise<boolean>
  installUpdate(): Promise<void>
  getUpdateStatus(): Promise<UpdateStatus>
  onUpdateStatus(cb: (status: UpdateStatus) => void): () => void
}

declare global {
  interface Window {
    workspace: WorkspaceApi
  }
}
