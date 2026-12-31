# Fanlight

A Chromium-based **workspace browser** where the primary object is **panels, not tabs**.
A single window holds many fully independent browser panels side by side — built for
developers, traders, and researchers who need many live web apps visible at once.

Feels like VS Code / Obsidian / Figma, not like Chrome.

## Install (Windows)

Grab the latest `Fanlight-<version>-x64-setup.exe` from the releases page, or
the `-portable.exe` if you'd rather not install anything.

**Windows will warn you on first run.** The build isn't code-signed yet — a
signing certificate costs a few hundred dollars a year and Fanlight is free, so
that's deferred until it's earning its keep. SmartScreen shows *"Windows
protected your PC"*; click **More info → Run anyway**.

That warning means "this publisher hasn't paid for a certificate", not "this
software is known to be harmful" — but you only have my word for that, so if
you'd rather not take it, build from source: `npm ci && npm run dist:win`
produces the same installer.

macOS and Linux builds aren't published yet. macOS specifically needs a signed,
notarised build to open at all on recent versions, so it's waiting on the same
certificate.

## Status

**Phase 1 MVP — done**

- ✅ Electron shell (real Chromium `WebContentsView`, no iframes)
- ✅ Browser panel with URL bar + Back / Forward / Reload / Stop
- ✅ Independent session per panel (isolated cookies / cache / storage)
- ✅ Split any panel Left / Right / Top / Bottom
- ✅ Preset layouts: 1 / 2 / 4 panels
- ✅ Drag dividers to resize
- ✅ Locked layout (no floating windows — everything stays docked)
- ✅ Automatic layout save + restore

**Phase 2 — done**

- ✅ Tabs inside panels (each tab its own `WebContentsView`, sharing the panel session)
- ✅ Workspace manager — multiple named workspaces, left-rail switcher, create / rename / delete, per-workspace saved sessions
- ✅ Keyboard shortcuts (resolved in main via `before-input-event`, so they fire even while a web page has focus)
- ✅ Command palette (Ctrl+K)
- ✅ Drag-and-drop layout editing — grab a panel's grip and drop it on another panel's edge to re-dock; the moved panel keeps its tabs/session

**Phase 3 — done**

- ✅ Sleeping panels / performance manager — every tab is Live / Paused / Sleeping. Idle background tabs auto-sleep (their `WebContentsView` is destroyed to free memory) and reload instantly on click; a live-tab budget caps memory; on restore only on-screen tabs load. Toolbar shows the live/asleep count.
- ✅ Workspace templates — Developer / Research / Trading / Personal, from the rail `+` menu or the command palette
- ✅ Multi-monitor — move the window between displays (Ctrl+Shift+←/→ or palette) and it reopens on the monitor you left it on
- ✅ Plugin API — internal plugin host with a typed capability surface (contribute commands + templates, open tabs, toggle DevTools); manage/enable in the Plugins modal. Ships three example plugins.
- ✅ Workspace sync — export/import all workspaces to a portable JSON file (put it in a Drive/Dropbox folder for cross-machine sync). A hosted backend for live cloud sync is the one piece that needs infrastructure + auth to supply.

Persistence is versioned (v1 → v2 → v3) with automatic migration on load.

### Settings

`Ctrl ,` or **Settings…** in the palette. New tab page, search engine
(Fanlight / Google / DuckDuckGo / Bing), history recording and retention, and the
performance tuning that used to be hardcoded — how long a background tab idles
before sleeping, and how many tabs stay loaded at once. The workspace switcher can live in the left rail or be folded into the top bar, and the rail auto-hides too. Both the panel chrome
and the workspace bar can auto-hide, collapsing to a thin strip you hover to
bring back — and right-clicking any bar (collapsed or not) offers "Keep this bar visible", which exempts that one bar from auto-hiding. Changes apply live, no
restart. Forget-on-exit, plugins and licences keep their own screens and are
linked from here.

### Fanlight search

Fanlight has a search engine of its own, at `casement://search/`. (The browser was
called Casement until version 0.4.0, and this address and its data folder keep that
name.) New installs start with it. If you already had the browser, your search engine
stays as it was.

To turn it on or off, choose **Search engine** in Settings: *Fanlight
(human-first)* or another engine. New tabs have their own setting, **New tab
page**: press **Use Fanlight** there, or enter `casement://search/`.

It asks two outside sources: Hacker News (`hn.algolia.com`) and Stack Exchange
(`api.stackexchange.com`, on Stack Overflow, Super User and Seasoned Advice
unless you pick others, up to five sites). It also searches its own index of
personal sites, described below. This is not a search of the whole web;
each results page also has a **Search Google instead** link. Each outside source
can be switched off under Settings → Fanlight search.

An outside source receives your search words and your network address. No
cookies or account details are sent. Filler words are usually left out of a
question, or of a search starting with "best way to": "how to keep cast iron
from rusting" is sent as "cast iron rusting".

**How results are ordered.** A result ranks higher the more of your search's
main words are in its title and text, and the higher its source placed it. A
word in the title counts twice as much as one found only in the text. Anything
posted before ChatGPT's release (30 November 2022), stories and questions with
replies, and posts from the index get a small lift. Results that score under 60%
on matching words are dropped. A post from the index stays if its title and text
together hold 60% of the main words and its title at least one of them. One page shows at most five results from one Stack
Exchange site or from Hacker News's own posts, and two from any other site.

Sites on the [HUGE AI Blocklist](https://github.com/laylavish/uBlockOrigin-HUGE-AI-Blocklist)
by laylavish (CC0) are hidden. A copy comes with the app, and a newer one is
fetched from GitHub about once a week, when you search. Fanlight does not judge
whether a page was written by AI; a site that is not on the list can still appear.

**Boost** on a result ranks its site higher and keeps it from being hidden by the
blocklist. **Block** hides the site. Both can be undone in Settings, and
forget-on-exit does not clear them.

**Daily allowance.** Stack Exchange allows about 300 free requests a day per
network address. A new search uses one for each site, so about 100 searches with
the three default sites. After that the page says the limit is used up, and
Hacker News still works.

**The index of personal sites.** Fanlight builds an index of its own, on your
computer, from the public feeds of about 47,500 personal sites on Kagi's
[Small Web list](https://github.com/kagisearch/smallweb). It holds up to 20 posts
from each feed, the 10 newest and the 10 oldest: the title, link, date and first
1,500 characters. It is kept in `search-index.db` in Fanlight's data folder. Words
in Chinese, Japanese or Thai are not looked up in it.

- **It builds itself while Fanlight is open,** as long as Fanlight is also your search
  engine. A first pass takes about 95 days at 500 sites a day, 24 days at 2,000 (the
  default) and 10 days at 5,000. A day's visits need Fanlight open for about two
  hours at 2,000 and five at 5,000. You choose the speed under Settings → Fanlight
  search, which also shows how far it is. Each site is visited again after about a
  month, or about three months at 500 a day.
- **It stops growing** at 1 GB, when the drive has under 2 GB free, on battery, while
  Windows uses a proxy, and when you choose another search engine. What it already
  holds stays and can still be searched, and it goes on by itself once the reason is
  gone.
- **What others see.** Your searches of the index never leave your computer; Hacker
  News and Stack Exchange still get the words, unless you switch them off. The
  sites on the list, and GitHub, where the list is kept, see an ordinary request for
  a public file, with your network address and the name "Fanlight". It holds no
  cookies and no search words. On later visits it repeats the version mark the
  site gave last time, so that an unchanged feed is not sent again.
- **Pause** stops the visits, and the index can still be searched. **Delete index**
  removes it from your computer and pauses the index, so that it stays empty until you press
  **Resume**. Forget-on-exit does not clear it: it holds public posts, not
  your browsing.

Searches are not added to History. An open results tab is saved with its
workspace, search words included, and restoring it runs the search again.

### History

`Ctrl H` or **History…** in the palette. Panels each keep their own Chromium
back/forward stack, but that dies with the tab — this is the durable record,
searchable by title or URL and grouped by day. Click an entry to open it in the
focused panel; remove entries individually or clear the lot.

Repeat visits collapse into one entry with a counter rather than filling the
list. Only `http(s)` pages are recorded — never `file://` or internal pages.
Recording can be switched off entirely in Settings, and entries past the
retention window are dropped at quit. Forget-on-exit prunes history too, so a
site you've asked to forget leaves nothing behind in it.

### Security

Browser-level defence, applied to every panel session. Configured under
Settings → Security & privacy.

- **Tracker blocking** — requests to known analytics, ad and pixel hosts are
  dropped. Subdomains match, and the top-level page is never blocked, only its
  subresources.
- **Sites are asked about, one at a time** — when a page wants the camera,
  microphone, location or notifications, Fanlight asks you, naming the site and
  what it would get. Answer once and it's remembered for that site (per site
  *and* per permission); remembered decisions are listed in Settings and can be
  taken back individually. Each permission can also be set to always allow or
  always block instead of asking. USB, serial and HID access is always denied.
  Electron grants most permission requests unless a handler says otherwise, so
  without this a page could reach your camera silently.
- **Navigation is scheme-limited** — a web page can only send itself to `http`,
  `https` or `about`, and cannot start a Fanlight search. It cannot open
  `file://` to read local disk, run `javascript:` against the current document,
  or hand off to an external protocol that launches another application. Typing such a URL yourself still
  works; the guard is on page-initiated navigation.
- **Prefer HTTPS** — plain `http://` is retried over `https://`, falling back
  if the site has no secure version. Loopback and private-network addresses are
  skipped, since routers and dev servers are commonly http-only.

**What this is not.** It is not antivirus and it cannot stop malware you choose
to run, nor protect an already-compromised machine. The strongest protection a
browser offers is a patched engine, which is what the auto-updater is for.

### Forget on exit

Wipe chosen sites when you quit while leaving everything else signed in — so a
shared machine doesn't keep a record of certain browsing, without logging you out
of shopping and banking every time. Open it from the palette ("Forget on Exit…").

- **Adult sites** — a built-in hostname filter, on by default once the feature is
  enabled.
- **Also forget these** — your own domains, subdomains included.
- **Never clear these** — a protected list that beats every other rule, seeded
  with common payment hosts so a broad keyword can't take out something that
  matters.
- Clears cookies and site storage (localStorage, IndexedDB, service workers,
  cache storage) per matched origin, and optionally the saved tab history.
  Anything unmatched is untouched.
- A live **dry run** shows exactly which saved sites would be forgotten vs kept
  before anything is deleted, and **Clear now** runs it on demand.

Worth knowing: banks and payment processors don't read your browsing history —
they see their own cookies, your device and network. So this won't change fraud
checks. What it does do is keep browsing off a shared machine and cut adtech
profiling, while preserving the logins that make checkout painless.

### Panel sharing (remote control)

Share a single panel with someone on a phone or another computer — like AnyDesk,
but scoped to **one browser panel**. Click the share icon in a panel's chrome
(or "Share This Panel…" in the palette) to get a link + QR code.

The guest opens the link in any browser — nothing to install. They see the live
panel and, unless you switch to view-only, can click, type, scroll and navigate
**inside that panel only**: no access to your other panels, workspaces, files, or
the app itself. The share follows the panel's active tab. **Boost** and **Block** in
Fanlight change a setting of the whole app, so both, and **Undo**, are off
in a panel while it is shared with control.

How it works: frames stream out of that panel's own `WebContents` via the Chrome
DevTools Protocol screencast; guest input comes back as `Input.dispatch*Event`.
The app runs a small HTTP + WebSocket server ([`src/main/share`](src/main/share))
that starts on the first share and **shuts down when the last one ends** — no
port is open otherwise.

Safety model:

- **Nobody joins without you letting them in.** A valid link only puts a guest in
  a waiting room — no frames are sent and no input accepted until you admit them.
  So a leaked or forwarded link is not, by itself, access. (Can be switched off
  per share for instant joins.)
- Admitting someone admits *them*, not their connection: a page refresh or a
  dropped signal resumes silently instead of asking you again. Disconnecting a
  guest revokes that, so they cannot reconnect their way back in, and all
  credentials die when the share ends.
- Links carry a 128-bit token and are compared in constant time; a wrong or
  missing token gets a 404 and the WebSocket upgrade is refused.
- One click stops the share; you can disconnect individual guests, or flip the
  whole session to view-only, at any time.
- Closing the panel (or the app) ends the share automatically.
- **LAN-only by default.** Internet access is a separate opt-in (below).
- A guest you admit can use **whatever accounts are already signed in inside that
  panel**. Admit only people you trust, and stop when you're done.

**Picking an address.** A machine usually has several IPv4 addresses and most
can't be reached from another device — `169.254.x.x` link-local ones in
particular (an adapter with no DHCP lease) produce the classic "loads, then
times out". Those are filtered out; the rest are ranked (real LAN first, then
VPN such as Tailscale, then this machine) and shown in a picker with a note on
who can reach each. If a link times out, choose another address.

**Internet access (optional).** Sharing works on your local network with no third
party involved. If you already run a VPN like Tailscale, its address in the
picker reaches your devices anywhere without any tunnel at all. To reach someone elsewhere, toggle *Internet access* in the share
dialog — it runs a [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)
quick tunnel and swaps the link for a public one. Nothing is installed for you: if
`cloudflared` isn't on your machine the toggle says so and stays off. The tunnel
dies with the last share. Keep the approval gate on when using a public link.

### Plugins

Plugins are internal modules implementing a small `WorkspacePlugin` contract
([`src/renderer/src/plugins`](src/renderer/src/plugins)) and registered with the
`pluginHost`. On activation a plugin gets a `PluginContext` to contribute
commands/templates and act on the focused panel. This is the seam an external
loader would extend. Bundled examples: Developer Tools, GitHub Quick Nav, Social
Template. Toggle them in **Manage Plugins…** (command palette).

### Keyboard

| Shortcut | Action | | Shortcut | Action |
|---|---|---|---|---|
| `Ctrl K` | Command palette | | `Ctrl \` | Split panel right |
| `Ctrl T` | New tab | | `Ctrl Shift \` | Split panel down |
| `Ctrl W` | Close tab | | `Ctrl Shift W` | Close panel |
| `Ctrl Tab` | Next tab | | `Ctrl Shift N` | New workspace |
| `Ctrl L` | Focus address bar | | `Ctrl Alt 1/2/4` | Layout preset |
| `Ctrl R` | Reload | | `Alt ←` / `Alt →` | Back / Forward |
| `Ctrl Shift →` | Window → next display | | `Ctrl Shift ←` | Window → prev display |
| `Ctrl ,` | Settings | | `Ctrl H` | History |

## Architecture

Real Chromium panels are native `WebContentsView`s owned by the **main** process.
The **renderer** (React) owns the layout tree + state and draws the chrome (per-panel
URL bars, dividers); it measures each panel's viewport rectangle and tells main where
to position the native view. There are **no iframes** — every panel is a real browser.

```
src/
  shared/      types + IPC contract (main ⇄ preload ⇄ renderer)
  main/        Electron main; owns WebContentsViews + persistence
    workspace/ WorkspaceManager, Panel (tab container), Tab, persistence
  preload/     contextBridge → window.workspace
  renderer/    React + Zustand + Tailwind
    layout/    pure binary split-tree engine
    store/     workspace store (state, native reconcile, autosave, workspaces)
    components/ WorkspaceRail, Toolbar, WorkspaceView (splitters),
                PanelFrame, TabStrip
```

Only the **active** workspace has live native panels; switching workspaces tears
them down and rebuilds the target's (on-disk sessions persist, so logins survive).

The layout is a **binary split tree** — a node is either a panel or a split of two
children — which yields 1 / 2 / 4 / N layouts and arbitrary resizing from one model.

Stack: Electron · TypeScript · React · Vite (electron-vite) · Zustand · TailwindCSS.

## Getting started

```bash
npm install
npm run dev        # hot-reloading dev build
```

Other scripts:

```bash
npm run build      # production build into out/
npm start          # preview the built app
npm run typecheck  # typecheck main + renderer
npm test           # unit tests
```

## Packaging

```bash
npm run dist:win
```

`dist:win` / `dist:mac` / `dist:linux` produce installers in `release/`
(`dist` builds for the current platform). Each run typechecks, builds,
regenerates the icon from [scripts/make-icon.mjs](scripts/make-icon.mjs), and
regenerates the attribution manifest before packaging.

Windows gives an NSIS installer and a portable exe; macOS a dmg + zip for
arm64 and x64; Linux an AppImage and a deb. **You can only build a platform on
that platform** — macOS signing and the dmg/AppImage tooling are OS-bound — so
[.github/workflows/release.yml](.github/workflows/release.yml) fans the build
out across runners on a `v*` tag.

**Code signing is not configured, and unsigned builds are what you get by
default.** Windows SmartScreen will warn on first run, and macOS Gatekeeper will
refuse to open the app without a signed, notarised build. Signing needs
certificates you have to buy and hold yourself:

| Platform | Set |
|---|---|
| Windows | `WIN_CSC_LINK` (path to `.pfx`), `WIN_CSC_KEY_PASSWORD` |
| macOS | `CSC_LINK`, `CSC_KEY_PASSWORD`, then `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` and flip `notarize: true` in `electron-builder.yml` |

The CI workflow reads these from repository secrets and simply produces unsigned
artifacts when they're absent.

## Updates

Fanlight bundles Chromium, which receives security fixes constantly, so an
update path is a safety requirement rather than a convenience. Updates are
served from **GitHub Releases** — free for a public repo, no server to run.

Installed builds check quietly on launch and every six hours, download in the
background, and wait for the user to hit **Restart & install** in the About
screen (there's also a **Check now** button). In a dev build the check reports
that it only runs in an installed build, rather than failing.

To publish an update: bump `version` in `package.json`, build, and attach the
artifacts to a GitHub release tagged `v<version>`. Set `publish.owner`/`repo` in
`electron-builder.yml` to your repo — CI does this automatically on a `v*` tag.

## Open-source attribution

Chromium ships under BSD-3-Clause and the npm dependencies under MIT, ISC and
similar licences; their notices have to travel with a binary. `npm run licenses`
walks the production dependency tree and writes `build/licenses.json` (currently
52 packages, all but one with its full licence text), which is packaged into
`resources/` and shown by **About & Open Source Licences** in the command
palette. Electron's own `LICENSE.electron.txt` and `LICENSES.chromium.html` ship
beside the executable and the About screen opens them.

That screen also carries the required disclaimer: this is a Chromium-based
browser, **not** Google Chrome, and is not affiliated with or endorsed by
Google. If you rebrand, keep that notice and don't use Google's marks. Note also
that Widevine DRM, Safe Browsing and Chrome Sync are *not* part of open-source
Chromium — each needs its own agreement — and shipping the H.264/AAC codecs
commercially may require an AVC patent licence.

The workspace is autosaved to `workspace.json` in Electron's `userData` directory and
restored on next launch.
