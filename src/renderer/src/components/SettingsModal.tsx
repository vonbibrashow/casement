import { useEffect, useState } from 'react'
import { stackExchangeName } from '@shared/host'
import {
  INDEX_SPEEDS,
  MAX_STACK_EXCHANGE_SITES,
  SEARCH_HOME,
  type AppSettings,
  type GatedPermission,
  type IndexSpeed,
  type IndexStatus,
  type PermissionPolicy,
  type SearchEngine,
  type SiteList,
  type SitePermission,
  type WorkspaceSwitcher
} from '@shared/types'
import { useWorkspace } from '../store/workspaceStore'
import { panelIds } from '../layout/tree'
import { FanlightLogo } from './FanlightLogo'
import { indexCounts, indexState, offersResume } from './indexText'

/** Consolidated preferences. Privacy, plugins and licences keep their own
 *  screens; this links out to them rather than duplicating their UI. */
export function SettingsModal(): JSX.Element | null {
  const open = useWorkspace((s) => s.settingsOpen)
  return open ? <ModalInner /> : null
}

function ModalInner(): JSX.Element {
  const close = useWorkspace((s) => s.closeSettings)
  const settings = useWorkspace((s) => s.settings)
  const update = useWorkspace((s) => s.updateSettings)
  const openPrivacy = useWorkspace((s) => s.openPrivacy)
  const openPlugins = useWorkspace((s) => s.openPlugins)
  const openAbout = useWorkspace((s) => s.openAbout)
  const openHistory = useWorkspace((s) => s.openHistory)
  const [count, setCount] = useState<number | null>(null)

  useEffect(() => {
    void window.workspace.historyCount().then(setCount)
  }, [])

  useEffect(() => {
    void window.workspace.focusChrome()
    const ids = panelIds(useWorkspace.getState().layout)
    ids.forEach((id) => void window.workspace.setPanelVisible(id, false))
    return () => panelIds(useWorkspace.getState().layout).forEach((id) => void window.workspace.setPanelVisible(id, true))
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  const jump = (fn: () => void): void => {
    close()
    fn()
  }

  return (
    <div className="absolute inset-0 z-50 flex items-start justify-center bg-black/50 pt-[6vh] backdrop-blur-sm" onPointerDown={close}>
      <div
        className="flex max-h-[86vh] w-[min(620px,94vw)] flex-col overflow-hidden rounded-xl border border-surface-border bg-surface shadow-2xl"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-surface-border px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-100">Settings</h2>
          <button onClick={close} className="rounded p-1 text-slate-500 hover:bg-surface-raised hover:text-slate-200">
            <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.6}>
              <path d="M6 6l8 8M14 6l-8 8" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        {!settings ? (
          <div className="px-4 py-10 text-center text-xs text-slate-500">Loading…</div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <Section title="Browsing">
              <Row label="New tab page" hint="Opened when a new tab or panel is created.">
                <div className="flex w-56 flex-col items-end gap-1.5">
                  <input
                    // Starts afresh when the button below changes the address.
                    key={settings.newTabUrl}
                    defaultValue={settings.newTabUrl}
                    onBlur={(e) => void update({ newTabUrl: e.target.value.trim() })}
                    spellCheck={false}
                    className="w-full rounded-md bg-surface-sunken px-2 py-1 text-[11px] text-slate-200 outline-none ring-accent/50 focus:ring-1"
                  />
                  {settings.newTabUrl !== SEARCH_HOME && (
                    <button
                      onClick={() => void update({ newTabUrl: SEARCH_HOME })}
                      className="rounded-md bg-surface-raised px-2.5 py-1 text-[11px] text-slate-200 hover:bg-surface-border"
                    >
                      Use Fanlight
                    </button>
                  )}
                </div>
              </Row>
              <Row label="Search engine" hint="Used when what you type isn't a URL.">
                <select
                  value={settings.searchEngine}
                  onChange={(e) => void update({ searchEngine: e.target.value as SearchEngine })}
                  className="w-56 rounded-md bg-surface-sunken px-2 py-1 text-[11px] text-slate-200 outline-none ring-accent/50 focus:ring-1"
                >
                  <option value="casement">Fanlight (human-first)</option>
                  <option value="google">Google</option>
                  <option value="duckduckgo">DuckDuckGo</option>
                  <option value="bing">Bing</option>
                </select>
              </Row>
              <Row
                label="Auto-hide tabs and address bar"
                hint="Each panel collapses its chrome to a thin strip; hover the panel's top edge — or press Ctrl L — to bring it back."
              >
                <Toggle on={settings.autoHideChrome} onClick={() => void update({ autoHideChrome: !settings.autoHideChrome })} />
              </Row>
              <Row
                label="Workspace switcher"
                hint="The side rail, or folded into the workspace name in the top bar — which already shows the active workspace."
              >
                <select
                  value={settings.workspaceSwitcher}
                  onChange={(e) => void update({ workspaceSwitcher: e.target.value as WorkspaceSwitcher })}
                  className="w-28 rounded-md bg-surface-sunken px-2 py-1 text-[11px] text-slate-200 outline-none ring-accent/50 focus:ring-1"
                >
                  <option value="rail">Side rail</option>
                  <option value="toolbar">Top bar</option>
                </select>
              </Row>
              {settings.workspaceSwitcher === 'rail' && (
                <Row label="Auto-hide side rail" hint="Hover the left edge of the window to bring it back.">
                  <Toggle on={settings.autoHideRail} onClick={() => void update({ autoHideRail: !settings.autoHideRail })} />
                </Row>
              )}
              <Row
                label="Auto-hide workspace bar"
                hint="Collapses the bar with the workspace name and status; hover the very top of the window to bring it back."
              >
                <Toggle on={settings.autoHideToolbar} onClick={() => void update({ autoHideToolbar: !settings.autoHideToolbar })} />
              </Row>
            </Section>

            <Section title="Fanlight search" icon={<FanlightLogo width={22} />}>
              <Row label="Hacker News" hint="Sends your search words and network address to hn.algolia.com.">
                <Toggle
                  label="Hacker News"
                  on={settings.searchHackerNews}
                  onClick={() => void update({ searchHackerNews: !settings.searchHackerNews })}
                />
              </Row>
              <Row label="Stack Exchange" hint="Sends your search words and network address to api.stackexchange.com.">
                <Toggle
                  label="Stack Exchange"
                  on={settings.searchStackExchange}
                  onClick={() => void update({ searchStackExchange: !settings.searchStackExchange })}
                />
              </Row>
              <Row
                label="Stack Exchange sites"
                hint="Up to five. Each uses one of about 300 free requests a day."
              >
                <Sites list="stackExchangeSites" label="Stack Exchange sites" sites={settings.stackExchangeSites} />
                <AddStackExchangeSite sites={settings.stackExchangeSites} />
              </Row>
              <OwnIndex settings={settings} />
              <Row label="Boosted sites" hint="Shown higher, and never hidden by the AI blocklist.">
                <Sites list="boostedSites" label="Boosted sites" sites={settings.boostedSites} />
              </Row>
              <Row label="Blocked sites" hint="Never shown in Fanlight.">
                <Sites list="blockedSites" label="Blocked sites" sites={settings.blockedSites} />
              </Row>
              <p className="pb-1 pt-1 text-[11px] leading-relaxed text-slate-500">
                No cookies or account details are sent. Searches are not added to History, but an open results tab is
                saved with its workspace. About once a week, a search also fetches the AI blocklist from GitHub.
              </p>
            </Section>

            <Section title="Security &amp; privacy">
              <Row
                label="Block trackers and ads"
                hint="Drops requests to known analytics, ad and pixel hosts in every panel."
              >
                <Toggle on={settings.blockTrackers} onClick={() => void update({ blockTrackers: !settings.blockTrackers })} />
              </Row>
              <Row
                label="Prefer HTTPS"
                hint="Retries plain http:// pages over https://, falling back if the site has no secure version. Local and private addresses are left alone."
              >
                <Toggle on={settings.httpsUpgrade} onClick={() => void update({ httpsUpgrade: !settings.httpsUpgrade })} />
              </Row>
              <Row label="Camera and microphone" hint="What happens when a site asks. Answers are remembered per site.">
                <PolicySelect value={settings.cameraMicPolicy} onChange={(v) => void update({ cameraMicPolicy: v })} />
              </Row>
              <Row label="Location" hint="Sites asking where you are.">
                <PolicySelect value={settings.locationPolicy} onChange={(v) => void update({ locationPolicy: v })} />
              </Row>
              <Row label="Notifications" hint="Sites asking to pop up desktop messages.">
                <PolicySelect value={settings.notificationsPolicy} onChange={(v) => void update({ notificationsPolicy: v })} />
              </Row>
              <SitePermissions />
              <p className="pb-1 pt-1 text-[11px] leading-relaxed text-slate-500">
                Access to USB, serial and HID devices is always refused, and pages cannot navigate to local files or
                launch other applications. These are browser-level protections — they are not antivirus, and the
                strongest defence remains keeping Fanlight updated.
              </p>
            </Section>

            <Section title="History">
              <Row label="Record browsing history" hint="Cookies and open tabs are saved regardless of this.">
                <Toggle on={settings.historyEnabled} onClick={() => void update({ historyEnabled: !settings.historyEnabled })} />
              </Row>
              <Row label="Keep history for" hint="0 keeps it until you clear it manually.">
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={0}
                    defaultValue={settings.historyRetentionDays}
                    onBlur={(e) => void update({ historyRetentionDays: Number(e.target.value) || 0 })}
                    className="w-20 rounded-md bg-surface-sunken px-2 py-1 text-[11px] text-slate-200 outline-none ring-accent/50 focus:ring-1"
                  />
                  <span className="text-[11px] text-slate-500">days</span>
                </div>
              </Row>
              <Row label="Saved pages" hint={count === null ? 'Counting…' : `${count} entries recorded.`}>
                <button
                  onClick={() => jump(openHistory)}
                  className="rounded-md bg-surface-raised px-2.5 py-1 text-xs text-slate-200 hover:bg-surface-border"
                >
                  View history
                </button>
              </Row>
            </Section>

            <Section title="Performance">
              <Row label="Sleep idle tabs after" hint="Background tabs unload to free memory, and reload when clicked.">
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    defaultValue={settings.sleepAfterMinutes}
                    onBlur={(e) => void update({ sleepAfterMinutes: Number(e.target.value) || 1 })}
                    className="w-20 rounded-md bg-surface-sunken px-2 py-1 text-[11px] text-slate-200 outline-none ring-accent/50 focus:ring-1"
                  />
                  <span className="text-[11px] text-slate-500">minutes</span>
                </div>
              </Row>
              <Row label="Maximum loaded tabs" hint="Above this, the least recently used are put to sleep.">
                <input
                  type="number"
                  min={1}
                  defaultValue={settings.maxLiveTabs}
                  onBlur={(e) => void update({ maxLiveTabs: Number(e.target.value) || 1 })}
                  className="w-20 rounded-md bg-surface-sunken px-2 py-1 text-[11px] text-slate-200 outline-none ring-accent/50 focus:ring-1"
                />
              </Row>
            </Section>

            <Section title="More">
              <LinkRow label="Forget on exit" hint="Wipe chosen sites when you quit." onClick={() => jump(openPrivacy)} />
              <LinkRow label="Plugins" hint="Enable or disable bundled extensions." onClick={() => jump(openPlugins)} />
              <LinkRow label="About & licences" hint="Version, updates and open-source notices." onClick={() => jump(openAbout)} />
            </Section>
          </div>
        )}
      </div>
    </div>
  )
}

function PolicySelect({ value, onChange }: { value: PermissionPolicy; onChange: (v: PermissionPolicy) => void }): JSX.Element {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as PermissionPolicy)}
      className="w-28 rounded-md bg-surface-sunken px-2 py-1 text-[11px] text-slate-200 outline-none ring-accent/50 focus:ring-1"
    >
      <option value="ask">Ask</option>
      <option value="allow">Always allow</option>
      <option value="block">Always block</option>
    </select>
  )
}

const KIND_LABEL: Record<GatedPermission, string> = {
  'camera-mic': 'camera & mic',
  location: 'location',
  notifications: 'notifications'
}

/** Sites whose answer was remembered, so a decision can be taken back. */
function SitePermissions(): JSX.Element | null {
  const [saved, setSaved] = useState<SitePermission[]>([])
  const refresh = (): void => void window.workspace.listSitePermissions().then(setSaved)
  useEffect(refresh, [])

  if (saved.length === 0) {
    return <p className="pb-1 pt-1 text-[11px] text-slate-600">No site decisions remembered yet.</p>
  }

  return (
    <div className="pb-1 pt-2">
      <div className="mb-1 flex items-center gap-2">
        <span className="text-[10px] uppercase tracking-wide text-slate-500">Remembered sites ({saved.length})</span>
        <button
          onClick={() => void window.workspace.forgetAllSitePermissions().then(refresh)}
          className="ml-auto rounded px-1.5 py-0.5 text-[10px] text-slate-500 hover:bg-red-500/20 hover:text-red-300"
        >
          Forget all
        </button>
      </div>
      <div className="max-h-32 space-y-0.5 overflow-y-auto">
        {saved.map((s) => (
          <div key={`${s.origin}:${s.kind}`} className="flex items-center gap-2 text-[11px]">
            <span className={s.granted ? 'text-emerald-400' : 'text-red-400'}>{s.granted ? 'allowed' : 'blocked'}</span>
            <span className="min-w-0 flex-1 truncate font-mono text-slate-400">{s.origin.replace(/^https?:\/\//, '')}</span>
            <span className="shrink-0 text-slate-600">{KIND_LABEL[s.kind]}</span>
            <button
              onClick={() => void window.workspace.forgetSitePermission(s.origin, s.kind).then(refresh)}
              title="Forget, so the site is asked again"
              className="shrink-0 rounded px-1 text-slate-600 hover:bg-surface-raised hover:text-slate-300"
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}

function Sites({ list, label, sites }: { list: SiteList; label: string; sites: string[] }): JSX.Element {
  const editSites = useWorkspace((s) => s.editSites)
  if (sites.length === 0) return <p className="w-56 text-[11px] text-slate-600">None yet</p>

  return (
    <ul aria-label={label} className="max-h-32 w-56 overflow-y-auto">
      {sites.map((site) => (
        <li key={site} className="flex items-center gap-2 text-[11px]">
          <span title={site} className="min-w-0 flex-1 truncate font-mono text-slate-400">
            {site}
          </span>
          <button
            onClick={() => void editSites(list, (now) => now.filter((other) => other !== site))}
            aria-label={`Remove ${site} from ${label}`}
            className="h-6 w-6 shrink-0 rounded text-sm leading-none text-slate-400 hover:bg-surface-raised hover:text-slate-200"
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  )
}

function OwnIndex({ settings }: { settings: AppSettings }): JSX.Element {
  const update = useWorkspace((s) => s.updateSettings)
  const deleting = useWorkspace((s) => s.indexDeletion === 'deleting')
  const [status, setStatus] = useState<IndexStatus | null>(null)

  useEffect(() => {
    void window.workspace.getIndexStatus().then(setStatus)
    return window.workspace.onIndexStatus(setStatus)
  }, [])

  const paused = offersResume(settings.indexPaused, status)
  return (
    <>
      <Row
        label="Own index"
        hint="Visits public feeds from the Small Web list. Your searches of the index stay on this computer."
      >
        <button
          onClick={() => !deleting && void update({ indexPaused: !paused })}
          aria-disabled={deleting}
          aria-label={paused ? 'Resume the index' : 'Pause the index'}
          className="rounded-md bg-surface-raised px-2.5 py-1 text-xs text-slate-200 hover:bg-surface-border aria-disabled:opacity-40"
        >
          {paused ? 'Resume' : 'Pause'}
        </button>
      </Row>
      {status && (
        <div className="pb-2 text-[11px] leading-relaxed text-slate-400">
          <p>{indexCounts(status)}</p>
          <p>{indexState(status)}</p>
        </div>
      )}
      <Row
        label="Index speed"
        hint="The slower the speed, the longer it takes to build the index: about 95 days at 500 sites a day, 24 days at 2,000 and 10 days at 5,000."
      >
        <select
          value={settings.indexSpeed}
          onChange={(e) => void update({ indexSpeed: Number(e.target.value) as IndexSpeed })}
          aria-label="Index speed"
          className="w-36 rounded-md bg-surface-sunken px-2 py-1 text-[11px] text-slate-200 outline-none ring-accent/50 focus:ring-1"
        >
          {INDEX_SPEEDS.map((speed) => (
            <option key={speed} value={speed}>
              {speed.toLocaleString('en-US')} sites a day
            </option>
          ))}
        </select>
      </Row>
      <DeleteIndex />
    </>
  )
}

function DeleteIndex(): JSX.Element {
  const deleteIndex = useWorkspace((s) => s.deleteIndex)
  const deletion = useWorkspace((s) => s.indexDeletion)
  // Null until it has asked once: only after that may the button take the focus.
  const [asking, setAsking] = useState<boolean | null>(null)

  return (
    <Row label="Delete index" hint="Removes all its posts from this computer, and pauses it so that it stays empty.">
      {asking ? (
        <div role="group" aria-label="Delete the index and pause it?" className="flex items-center gap-2">
          <span className="text-[11px] text-slate-400">Delete the index and pause it?</span>
          <button
            onClick={() => {
              setAsking(false)
              void deleteIndex()
            }}
            className="rounded-md bg-red-500/20 px-2.5 py-1 text-xs font-medium text-red-300 hover:bg-red-500/30"
          >
            Delete
          </button>
          <button
            autoFocus
            onClick={() => setAsking(false)}
            className="rounded-md px-2 py-1 text-xs text-slate-400 hover:text-slate-200"
          >
            Cancel
          </button>
        </div>
      ) : (
        // Not disabled while deleting, which would take the keyboard focus away.
        <button
          autoFocus={asking === false}
          aria-disabled={deletion === 'deleting'}
          onClick={() => deletion !== 'deleting' && setAsking(true)}
          className="rounded-md bg-surface-raised px-2.5 py-1 text-xs text-slate-200 hover:bg-surface-border aria-disabled:opacity-40"
        >
          {deletion === 'deleting' ? 'Deleting…' : 'Delete index…'}
        </button>
      )}
      {!asking && deletion === 'deleted' && (
        <p role="status" className="mt-1 text-[11px] text-slate-400">
          Index deleted.
        </p>
      )}
      {!asking && deletion === 'failed' && (
        <p role="alert" className="mt-1 w-56 text-[11px] text-amber-300/80">
          The index could not be deleted. It stays paused. Restart Fanlight and try again.
        </p>
      )}
    </Row>
  )
}

function AddStackExchangeSite({ sites }: { sites: string[] }): JSX.Element {
  const editSites = useWorkspace((s) => s.editSites)
  const [typed, setTyped] = useState('')
  const [problem, setProblem] = useState('')

  const add = (): void => {
    const site = stackExchangeName(typed)
    if (!site) return setProblem('Enter a site name, such as cooking.')
    if (!sites.includes(site)) {
      if (sites.length >= MAX_STACK_EXCHANGE_SITES) return setProblem('Five is the most. Remove one first.')
      void editSites('stackExchangeSites', (now) => [...now, site])
    }
    setTyped('')
    setProblem('')
  }

  return (
    <form
      className="mt-1.5 w-56"
      onSubmit={(e) => {
        e.preventDefault()
        add()
      }}
    >
      <div className="flex gap-1.5">
        <input
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value)
            setProblem('')
          }}
          aria-label="Add a Stack Exchange site"
          placeholder="e.g. gardening"
          spellCheck={false}
          className="min-w-0 flex-1 rounded-md bg-surface-sunken px-2 py-1 text-[11px] text-slate-200 outline-none ring-accent/50 focus:ring-1"
        />
        <button className="shrink-0 rounded-md bg-surface-raised px-2.5 py-1 text-xs text-slate-200 hover:bg-surface-border">
          Add
        </button>
      </div>
      {problem && (
        <p role="alert" className="mt-1 text-[11px] text-amber-300/80">
          {problem}
        </p>
      )}
    </form>
  )
}

function Section({
  title,
  icon,
  children
}: {
  title: string
  icon?: React.ReactNode
  children: React.ReactNode
}): JSX.Element {
  return (
    <div className="border-b border-surface-border last:border-b-0">
      <div className="flex items-center gap-2 px-4 pt-3 text-[10px] uppercase tracking-wide text-slate-500">
        {icon}
        {title}
      </div>
      <div className="px-4 py-2">{children}</div>
    </div>
  )
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }): JSX.Element {
  return (
    <div className="flex items-start gap-4 py-2">
      <div className="min-w-0 flex-1">
        <div className="text-xs text-slate-200">{label}</div>
        {hint && <div className="mt-0.5 text-[11px] leading-relaxed text-slate-500">{hint}</div>}
      </div>
      <div className="shrink-0 pt-0.5">{children}</div>
    </div>
  )
}

function LinkRow({ label, hint, onClick }: { label: string; hint: string; onClick: () => void }): JSX.Element {
  return (
    <button onClick={onClick} className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-surface-raised">
      <div className="min-w-0 flex-1">
        <div className="text-xs text-slate-200">{label}</div>
        <div className="mt-0.5 text-[11px] text-slate-500">{hint}</div>
      </div>
      <span className="shrink-0 text-slate-600">›</span>
    </button>
  )
}

function Toggle({ label, on, onClick }: { label?: string; on: boolean; onClick: () => void }): JSX.Element {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onClick}
      className={`flex h-5 w-9 items-center rounded-full px-0.5 transition ${on ? 'bg-accent' : 'bg-surface-border'}`}
    >
      <span className={`h-4 w-4 rounded-full bg-white transition ${on ? 'translate-x-4' : ''}`} />
    </button>
  )
}
