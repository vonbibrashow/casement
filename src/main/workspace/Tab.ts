import { WebContentsView } from 'electron'
import type { PanelBounds, TabUpdate } from '@shared/types'
import { comboFromCode, resolveCommand, type CommandId } from '@shared/keymap'
import { recordVisit, updateTitle } from '../history'
import { noteVisitedOrigin } from '../privacy/origins'
import { hardenSession, isPageNavigationAllowed } from '../security/harden'
import { isSearchPage, SearchGuard } from '../search/guard'
import { getSettings } from '../settings'
import { shouldFallBack, upgradeToHttps } from './urls'

export interface TabCallbacks {
  update(u: TabUpdate): void
  /** A keyboard shortcut fired while this tab's page had focus. */
  shortcut(command: CommandId): void
  /** This tab's page gained focus. */
  focus(): void
}

/**
 * A single tab: a real Chromium `WebContentsView`. All tabs in a panel share the
 * panel's session partition, so they behave like tabs in one browser window
 * while staying isolated from other panels.
 */
export class Tab {
  readonly id: string
  readonly panelId: string
  readonly view: WebContentsView
  private bounds: PanelBounds = { x: 0, y: 0, width: 0, height: 0 }
  private visible = false
  private searchGuard = new SearchGuard()

  constructor(panelId: string, id: string, private cb: TabCallbacks) {
    this.panelId = panelId
    this.id = id
    hardenSession(`persist:panel-${panelId}`)
    this.view = new WebContentsView({
      webPreferences: {
        partition: `persist:panel-${panelId}`,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })
    this.view.setVisible(false)
    this.wireEvents()
  }

  private emit(patch: Omit<TabUpdate, 'panelId' | 'tabId'>): void {
    this.cb.update({ panelId: this.panelId, tabId: this.id, ...patch })
  }

  private wireEvents(): void {
    const wc = this.view.webContents
    const pushNav = (): void =>
      this.emit({
        url: wc.getURL(),
        title: wc.getTitle(),
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward()
      })

    wc.on('did-start-loading', () => this.emit({ isLoading: true }))
    wc.on('did-stop-loading', () => {
      this.emit({ isLoading: false })
      pushNav()
    })
    wc.on('did-navigate', (_e, url) => {
      // The upgraded page loaded (error pages do not fire this), so a later
      // failure there must not quietly drop to plain http.
      this.fallback = null
      noteVisitedOrigin(url)
      pushNav()
      void recordVisit(wc.getURL(), wc.getTitle())
    })
    // Embedded frames store data too, so forget-on-exit has to know about them.
    wc.on('did-frame-navigate', (_e, url) => noteVisitedOrigin(url))
    wc.on('did-navigate-in-page', pushNav)
    wc.on('page-title-updated', (_e, title) => {
      this.emit({ title })
      // Titles usually arrive after the navigation, so backfill the entry.
      void updateTitle(wc.getURL(), title)
    })
    wc.on('focus', () => this.cb.focus())

    // Intercept app shortcuts before the page sees them, so they work while a
    // web page is focused.
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      const mod = input.control || input.meta
      if (!mod && !input.alt) return
      const command = resolveCommand(comboFromCode(mod, input.alt, input.shift, input.code))
      if (command) {
        event.preventDefault()
        this.cb.shortcut(command)
      }
    })

    // Locked workspace: keep navigation docked inside this tab. Failures here
    // must be swallowed like any other navigation — a popup to a dead host
    // would otherwise reject unhandled in the main process.
    wc.setWindowOpenHandler(({ url }) => {
      // A page asking to open file://, javascript: or an external protocol is
      // trying to reach somewhere it has no business going.
      if (isPageNavigationAllowed(url)) this.load(url)
      return { action: 'deny' }
    })

    // Same guard for navigations the page drives itself, including iframes.
    // External protocol handlers can launch other applications, so a page must
    // never be able to trigger one unprompted.
    const mayOpen = (url: string): boolean =>
      this.searchGuard.allowNavigate(this.committedUrl(), url) && (isSearchPage(url) || isPageNavigationAllowed(url))
    wc.on('will-navigate', (event, url) => {
      if (!mayOpen(url)) event.preventDefault()
    })
    wc.on('will-frame-navigate', (event) => {
      const allowed = event.isMainFrame ? mayOpen(event.url) : isPageNavigationAllowed(event.url)
      if (!allowed) event.preventDefault()
    })
    // Permission to redirect to a search lasts for one navigation. Going back or
    // forward reports no will-navigate, so an old permission must end here, which
    // comes before will-navigate.
    wc.on('did-start-navigation', (event) => {
      if (event.isMainFrame && !event.isSameDocument) this.searchGuard.navigationStarted()
    })
    wc.on('will-redirect', (event) => {
      const allowed = event.isMainFrame ? this.searchGuard.allowRedirect(event.url) : !isSearchPage(event.url)
      if (!allowed) event.preventDefault()
    })

    // If an https upgrade cannot connect, fall back to the original http URL
    // rather than stranding the user on an error page.
    wc.on('did-fail-load', (_e, code, _desc, failedUrl, isMainFrame) => {
      if (!isMainFrame || !this.fallback) return
      const { httpUrl, httpsUrl, onCertificateError } = this.fallback
      if (!shouldFallBack(code, failedUrl, httpsUrl, onCertificateError)) return
      this.fallback = null
      void wc.loadURL(httpUrl).catch(() => {})
    })
  }

  /**
   * The address of the page now in the tab. Not getURL(), which does not promise to leave out
   * an address still being loaded, while the old page can still act.
   */
  private committedUrl(): string {
    try {
      return this.view.webContents.mainFrame.url
    } catch {
      // The frame is gone, as after a crash, and so is any page with a claim to be the search page.
      return ''
    }
  }

  /** Remembers an https address we chose, so a connection failure can fall back. */
  private fallback: { httpUrl: string; httpsUrl: string; onCertificateError: boolean } | null = null

  /** `httpFallback` is the http form of an address typed without a scheme. */
  load(url: string, httpFallback: string | null = null): void {
    this.searchGuard.navigationStarted()
    void this.view.webContents.loadURL(this.applyHttpsUpgrade(url, httpFallback)).catch(() => {})
  }

  /** Upgrade plain http:// to https://, if the user has that switched on. */
  private applyHttpsUpgrade(url: string, httpFallback: string | null): string {
    this.fallback = null
    if (!getSettings().httpsUpgrade) return url
    if (httpFallback) {
      // The user never asked for http here, so a bad certificate must be shown
      // rather than quietly answered with an unprotected page.
      this.fallback = { httpUrl: httpFallback, httpsUrl: url, onCertificateError: false }
      return url
    }
    const upgraded = upgradeToHttps(url)
    if (!upgraded) return url
    this.fallback = { httpUrl: url, httpsUrl: upgraded, onCertificateError: true }
    return upgraded
  }

  setBounds(bounds: PanelBounds): void {
    this.bounds = bounds
    this.applyBounds()
  }

  setVisible(visible: boolean): void {
    this.visible = visible
    this.view.setVisible(visible)
    this.applyBounds()
  }

  private applyBounds(): void {
    const b = this.bounds
    this.view.setBounds(
      this.visible
        ? { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) }
        : { x: 0, y: 0, width: 0, height: 0 }
    )
  }

  back(): void {
    const h = this.view.webContents.navigationHistory
    if (h.canGoBack()) h.goBack()
  }

  forward(): void {
    const h = this.view.webContents.navigationHistory
    if (h.canGoForward()) h.goForward()
  }

  reload(): void {
    this.view.webContents.reload()
  }

  stop(): void {
    this.view.webContents.stop()
  }

  toggleDevTools(): void {
    const wc = this.view.webContents
    if (wc.isDevToolsOpened()) wc.closeDevTools()
    else wc.openDevTools({ mode: 'detach' })
  }

  focus(): void {
    this.view.webContents.focus()
  }

  destroy(): void {
    this.view.webContents.close()
  }
}
