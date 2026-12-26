# Stage 1: Safe Base Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the confirmed bugs, make workspace saves crash-safe, and bring the browser engine up to date, so search can be built on a sound base.

**Architecture:** Logic with bugs in it moves out of Electron-bound classes into small plain modules that can be tested directly. The existing classes call those modules. The engine upgrade comes last, so the new tests guard it.

**Tech Stack:** Electron, TypeScript, electron-vite 2.3 with Vite 5 (unchanged), Vitest 3.

**Spec:** `docs/superpowers/specs/2026-12-26-human-first-search-design.md`, "Stage 1: make the base safe"

## Global Constraints

- Electron `^45.8.2`; `ws` `^8.23.4`.
- Vitest `^3.2.7`. Vitest 4 and later need Vite 6 and this project is on Vite 5.
- Every fix gets a test that fails before the fix.
- Work on a new branch, `stage-1-safe-base`. Do not push.
- Leave the existing uncommitted `.gitignore` change alone: commit by path.
- Not in this stage: pop-up sign-in, audio in sleeping tabs, tracker blocking on a tracker's own site.
- Never run the app against the real profile while testing. Always pass `--user-data-dir=<temporary folder>`.

## Review Focus

1. **"Clear now" while forgotten tabs are open:** they must not come back at the next autosave. (Task 4)
2. **Two saves at once:** the newest state wins and the file is never mixed. (Task 3)
3. **Antivirus briefly locks the workspace file on Windows:** the save retries instead of failing. (Task 3)
4. **A workspace file from a newer Casement:** it is backed up, not replaced by an empty workspace. (Task 3)
5. **`http://example.com:8080`, where HTTPS answers with nonsense:** the page still opens over `http`. (Task 1)

## Files

| File | Responsibility |
|---|---|
| `vitest.config.ts` (new) | Test setup, `@shared` alias |
| `src/main/workspace/urls.ts` (new) | Typed text to address; HTTPS upgrade and fallback rules |
| `src/main/share/request.ts` (new) | Safe parsing of share requests and guest messages |
| `src/main/atomicWrite.ts` (new) | Crash-safe file replacement |
| `src/main/privacy/origins.ts` (new) | Which sites and panel sessions a cleanup covers |
| `src/renderer/src/store/forget.ts` (new) | Drops forgotten tabs from open workspaces |
| `Tab.ts`, `WorkspaceManager.ts`, `persistence.ts`, `ShareServer.ts`, `ShareSession.ts`, `clientPage.ts`, `cleaner.ts`, `workspaceStore.ts`, `PrivacyModal.tsx` | Call the modules above |

Tests sit beside the code as `*.test.ts`.

---

### Task 1: Addresses and HTTPS fallback

**Files:**
- Create: `vitest.config.ts`, `src/main/workspace/urls.ts`, `src/main/workspace/urls.test.ts`
- Modify: `package.json`, `src/main/workspace/Tab.ts:108-156`, `src/main/workspace/WorkspaceManager.ts:109,118,201-212`

**Interfaces:**
- Produces:
  - `isLocalHost(host: string): boolean`
  - `normalizeUrl(input: string, searchUrl: (q: string) => string): string`
  - `upgradeToHttps(url: string): string | null` (null means leave it alone)
  - `shouldFallBack(code: number, failedUrl: string, upgradedUrl: string): boolean`
  - npm script `test`

- [ ] **Step 1: Create the branch and add Vitest**

```bash
git switch -c stage-1-safe-base
npm install -D vitest@^3.2.7
```

Add `"test": "vitest run"` to scripts. `vitest.config.ts` uses the node environment, includes `src/**/*.test.ts`, and maps `@shared` to `src/shared`.

- [ ] **Step 2: Write the failing tests**

```ts
const search = (q: string) => `SEARCH:${q}`
it.each([
  ['localhost', 'http://localhost'],
  ['localhost:3000', 'http://localhost:3000'],
  ['localhost:3000/a?b=1', 'http://localhost:3000/a?b=1'],
  ['127.0.0.1:8080', 'http://127.0.0.1:8080'],
  ['192.168.1.1', 'http://192.168.1.1'],
  ['[::1]:3000', 'http://[::1]:3000'],
  ['example.com', 'https://example.com'],
  ['8.8.8.8', 'https://8.8.8.8'],
  ['https://a.test/x', 'https://a.test/x'],
  ['about:blank', 'about:blank'],
  ['', 'about:blank'],
  ['localhost not working', 'SEARCH:localhost not working'],
  ['sourdough', 'SEARCH:sourdough']
])('normalizes %s', (input, out) => expect(normalizeUrl(input, search)).toBe(out))

it.each(['localhost', 'app.localhost', 'nas.local', '127.0.0.1', '10.0.0.5', '172.16.0.1', '172.20.0.5', '172.31.9.9', '192.168.0.2', '[::1]'])(
  '%s is local', (h) => expect(isLocalHost(h)).toBe(true))
it.each(['10news.com', '100.24.1.1', '1078.com', '172.32.0.1', '172.15.0.1', '192x168.com'])(
  '%s is not local', (h) => expect(isLocalHost(h)).toBe(false))

it('upgrades public http only', () => {
  expect(upgradeToHttps('http://example.com')).toBe('https://example.com/')
  expect(upgradeToHttps('http://example.com:8080/x')).toBe('https://example.com:8080/x')
  expect(upgradeToHttps('http://172.20.0.5/')).toBeNull()
  expect(upgradeToHttps('https://example.com/')).toBeNull()
  expect(upgradeToHttps('http://')).toBeNull()
})

it('falls back when https cannot connect', () => {
  expect(shouldFallBack(-102, 'https://a.test/', 'https://a.test')).toBe(true) // refused, no slash
  expect(shouldFallBack(-107, 'https://a.test:8080/', 'https://a.test:8080/')).toBe(true)
  expect(shouldFallBack(-3, 'https://a.test/', 'https://a.test/')).toBe(false) // aborted
  expect(shouldFallBack(-102, 'https://b.test/', 'https://a.test/')).toBe(false)
})
```

- [ ] **Step 3: Run `npm test`.** Expected: FAIL, `urls` module not found.

- [ ] **Step 4: Implement `urls.ts`**

Private IPv4 ranges match all four numbers, never a prefix. `shouldFallBack` compares both addresses after `new URL(x).href` and uses the existing code list plus `-102`.

- [ ] **Step 5: Use it.** Remove `normalizeUrl` from `WorkspaceManager.ts` and pass `searchUrlFor` at both call sites. Replace the checks in `Tab.ts`, keeping the `httpsUpgrade` setting check there.

- [ ] **Step 6: Run `npm test` and `npm run typecheck`.** Expected: both pass.

- [ ] **Step 7: Commit**

```bash
git add vitest.config.ts package.json package-lock.json src/main/workspace docs
git commit -m "Open local addresses directly and fall back from failed HTTPS" -- vitest.config.ts package.json package-lock.json src/main/workspace docs
```

---

### Task 2: Sharing survives bad input and scrolls the right way

**Files:**
- Create: `src/main/share/request.ts`, `src/main/share/request.test.ts`, `src/main/share/ShareSession.test.ts`, `src/main/share/clientPage.test.ts`
- Modify: `src/main/share/ShareServer.ts:83,102`, `src/main/share/ShareSession.ts:272-280`, `src/main/share/clientPage.ts:157,171`

**Interfaces:**
- Produces:
  - `parseRequestUrl(raw: string | undefined): URL | null` (fixed base `http://localhost`; the Host header is never used)
  - `parseGuestMessage(raw: string): Record<string, unknown> | null` (null unless it is a plain object)

- [ ] **Step 1: Write the failing tests**

```ts
it.each(['//', 'http://', '//:99999'])('rejects %s', (u) => expect(parseRequestUrl(u)).toBeNull())
it('reads path and query', () => {
  const u = parseRequestUrl('/ws?token=abc')!
  expect([u.pathname, u.searchParams.get('token')]).toEqual(['/ws', 'abc'])
})
it.each(['null', '1', '"x"', '[]', '{', ''])('ignores guest message %s', (m) => expect(parseGuestMessage(m)).toBeNull())
it('accepts an object', () => expect(parseGuestMessage('{"type":"nav"}')).toEqual({ type: 'nav' }))
```

`ShareSession.test.ts`: admit a fake socket (an `EventEmitter` with `readyState: 1`, `send` and `close`) with `requireApproval = false`, retarget to a stub WebContents, then assert `socket.emit('message', 'null')` does not throw.

`clientPage.test.ts`: run the page's `<script>` body in `node:vm` with stub `document`, `window`, `WebSocket`, `Image`, `localStorage` and `location` that record listeners and sent messages. The canvas stub is 100 by 100 at the origin. Then:

```ts
fire('wheel', { deltaX: 0, deltaY: 100, clientX: 50, clientY: 50 })
expect(lastSent()).toMatchObject({ type: 'wheel', deltaY: 100 }) // wheel down scrolls down
fire('touchstart', { touches: [{ clientX: 50, clientY: 80 }] })
fire('touchmove', { touches: [{ clientX: 50, clientY: 30 }] })
expect(lastSent()).toMatchObject({ type: 'wheel', deltaY: 50 }) // finger up scrolls down
```

- [ ] **Step 2: Run `npm test`.** Expected: FAIL. Missing module, a `TypeError` on `null`, and `deltaY` of `-100` and `-50`.

- [ ] **Step 3: Implement.** A null address gives a 400 response for page requests and `socket.destroy()` for upgrades. A null guest message is ignored. Wheel sends `e.deltaX`/`e.deltaY`; touch sends `-dx`/`-dy`.

- [ ] **Step 4: Run `npm test` and `npm run typecheck`.** Expected: both pass.

- [ ] **Step 5: Commit** `src/main/share` by path: `Stop bad requests crashing a share, and fix guest scrolling`

---

### Task 3: Crash-safe workspace saves

**Files:**
- Create: `src/main/atomicWrite.ts`, `src/main/atomicWrite.test.ts`, `src/main/workspace/persistence.test.ts`
- Modify: `src/main/workspace/persistence.ts:9-15,37-41`

**Interfaces:**
- Produces: `writeFileAtomic(target: string, data: string, rename?: typeof import('node:fs/promises').rename): Promise<void>`
- `loadApp()` and `saveApp(state)` keep their signatures.

- [ ] **Step 1: Write the failing tests** (real temporary folder; mock `electron` so `app.getPath` returns it)

```ts
it('keeps the old file when the write fails', async () => {
  await writeFileAtomic(target, 'old')
  await expect(writeFileAtomic(target, 'new', async () => { throw Object.assign(new Error(), { code: 'EIO' }) })).rejects.toThrow()
  expect(await readFile(target, 'utf8')).toBe('old')
  expect(await readdir(dir)).toEqual([basename(target)]) // no leftovers
})
it('retries while the file is locked', async () => {
  let n = 0
  await writeFileAtomic(target, 'x', async (a, b) => { if (++n < 3) throw Object.assign(new Error(), { code: 'EPERM' }); return rename(a, b) })
  expect(await readFile(target, 'utf8')).toBe('x')
})
it('last of many overlapping writes wins', async () => {
  await Promise.all(Array.from({ length: 20 }, (_, i) => writeFileAtomic(target, String(i))))
  expect(await readFile(target, 'utf8')).toBe('19')
})
it.each(['{"version":3,"works', '{"version":99}'])('backs up an unreadable workspace: %s', async (raw) => {
  await writeFile(workspaceFile, raw)
  expect(await loadApp()).toBeNull()
  const backup = (await readdir(dir)).find((f) => /^workspace\.unreadable-\d+\.json$/.test(f))!
  expect(await readFile(join(dir, backup), 'utf8')).toBe(raw)
})
it('makes no backup on first run', async () => {
  expect(await loadApp()).toBeNull()
  expect(await readdir(dir)).toEqual([])
})
```

- [ ] **Step 2: Run `npm test`.** Expected: FAIL.

- [ ] **Step 3: Implement `writeFileAtomic`.** Write to a temporary file in the same folder, flush it to disk, then rename over the target. Writes to the same target queue up. Retry the rename up to 5 times, 50 ms apart, on `EPERM`, `EACCES` or `EBUSY`. Remove the temporary file on failure.

- [ ] **Step 4: Update `persistence.ts`.** `saveApp` uses `writeFileAtomic`. `loadApp` returns null for a missing file; if the file exists but does not parse, it copies it to `workspace.unreadable-<epoch ms>.json` first.

- [ ] **Step 5: Run `npm test` and `npm run typecheck`.** Expected: both pass.

- [ ] **Step 6: Commit** the four files by path: `Make workspace saves crash-safe and back up unreadable files`

---

### Task 4: Forget on exit covers everything it promises

**Files:**
- Create: `src/main/privacy/origins.ts`, `src/main/privacy/origins.test.ts`, `src/renderer/src/store/forget.ts`, `src/renderer/src/store/forget.test.ts`
- Modify: `src/main/privacy/cleaner.ts:49-111`, `src/main/history.ts`, `src/main/workspace/Tab.ts` (navigation events), `src/renderer/src/store/workspaceStore.ts`, `src/renderer/src/components/PrivacyModal.tsx:56-63`

**Interfaces:**
- Produces:
  - `noteVisitedOrigin(url: string): void` and `visitedOrigins(): string[]`, held in memory only and never written to disk
  - `originsToForget(seenUrls: string[], cookieHosts: string[], rules: PrivacyRules): string[]`
  - `listPanelPartitions(userData: string): Promise<string[]>`
  - `allHistoryUrls(): Promise<string[]>` in `history.ts`
  - `forgetTabs(panels: Record<string, PanelState>, hosts: string[], freshTab: () => TabState): Record<string, PanelState>`
  - store action `forgetHosts(hosts: string[]): void`

- [ ] **Step 1: Write the failing tests**

```ts
const rules = { ...DEFAULT_RULES, enabled: true, clearAdult: false, forgetDomains: ['forget.test'], keepDomains: ['keep.forget.test'] }
it('covers both schemes and www without having seen the site', () =>
  expect(originsToForget([], [], rules)).toEqual(expect.arrayContaining(
    ['https://forget.test', 'https://www.forget.test', 'http://forget.test', 'http://www.forget.test'])))
it('covers subdomains and ports that were visited', () =>
  expect(originsToForget(['https://m.forget.test:8443/a'], [], rules)).toContain('https://m.forget.test:8443'))
it('covers hosts known only from cookies', () =>
  expect(originsToForget([], ['shop.forget.test'], rules)).toContain('https://shop.forget.test'))
it('never includes kept or unrelated sites', () => {
  const out = originsToForget(['https://keep.forget.test/', 'https://other.test/'], [], rules)
  expect(out.filter((o) => /keep|other/.test(o))).toEqual([])
})
it('finds sessions of closed panels', async () => { // folder holds Partitions/panel-a, panel-b, misc
  expect((await listPanelPartitions(dir)).sort()).toEqual(['persist:panel-a', 'persist:panel-b'])
})
it('returns none when no session folder exists', async () => expect(await listPanelPartitions(empty)).toEqual([]))
```

`forget.test.ts` asserts that:
- a tab on `www.forget.test` is removed when hosts contains `forget.test`;
- other tabs are untouched;
- removing the active tab activates a remaining one, with status `live`;
- a panel left empty gets exactly one tab from `freshTab`, made active.

- [ ] **Step 2: Run `npm test`.** Expected: FAIL, modules not found.

- [ ] **Step 3: Implement both modules.** `Tab.ts` calls `noteVisitedOrigin` on `did-navigate` and `did-frame-navigate`.

- [ ] **Step 4: Update `runCleanup`.** Gather seen URLs from visited origins, saved tabs and history before pruning anything. Use `listPanelPartitions` in place of the saved-workspace list, eight sessions at a time so quitting stays inside the existing 8-second limit. In each session, remove matching cookies as now, then clear every origin from `originsToForget`. Drop `'websql'` from the storage list; newer Electron removed it.

- [ ] **Step 5: Fix "Clear now".** When `rules.clearHistory` is on, `PrivacyModal` calls `forgetHosts(report.hosts)` after `clearNow` resolves. The action applies `forgetTabs` to the active workspace through `commit` and to every inactive workspace, then schedules a save.

- [ ] **Step 6: Run `npm test` and `npm run typecheck`.** Expected: both pass.

- [ ] **Step 7: Commit** the files above by path: `Make forget-on-exit cover closed panels, www and cookie-less sites`

---

### Task 5: Engine upgrade and full check

**Files:**
- Modify: `package.json`, `package-lock.json`, `.github/workflows/release.yml`, `README.md`, and any source the typecheck flags

**Interfaces:**
- Consumes: the `test` script from Task 1.

- [ ] **Step 1: Upgrade**

```bash
npm install -D electron@^45.8.2
npm install ws@^8.23.4
npm audit fix
npx install-electron --no
```

Electron no longer downloads itself on install, so add `"predev"` and `"prestart"` scripts that run `install-electron --no`. Do not use `npm audit fix --force`: it would downgrade the updater.

- [ ] **Step 2: Run `npm run typecheck`, `npm test` and `npm run build`.** Expected: all pass. Check any failure against Electron's breaking-changes page before editing.

- [ ] **Step 3: Run `npm audit --omit=dev`.** Expected: nothing for `ws` or `js-yaml`. The updater's moderate `semver` notice may remain; record it.

- [ ] **Step 4: Check the real app** with `npx electron . --user-data-dir=<temporary folder>`. Every line must hold:
  - `localhost:<port>` opens a local test server, and an `http`-only site opens.
  - Splitting panels, tabs, dragging, the command palette and Settings work, and the address bar accepts typing.
  - A site asking for the camera shows the prompt; Block is respected.
  - Sharing: a guest page opened on this computer waits for approval, then shows the panel, takes clicks and typing, and scrolls the right way.
  - `GET //` sent to the share port gets a 400 and the app keeps running.
  - Forget on exit: with a listed site opened at its `www.` address and in a since-closed panel, quit and reopen. No cookies or local storage remain for it, and an unlisted site keeps its data.
  - Quit and reopen restores workspaces and tabs.

- [ ] **Step 5: Check an existing profile.** With Casement closed, copy a profile made by the old version to a temporary folder and open the copy. Workspaces, history and logins must survive. **Ask the owner before copying their real profile;** otherwise create one with the 0.3.0 build.

- [ ] **Step 6: Run `npm run pack`** and open the packaged app from `release/win-unpacked` with a temporary profile. Expected: it starts and About shows Electron 45.

- [ ] **Step 7: Add `npm test` to the release workflow** before `npm run prepackage`. In the README, document `npm test` and delete the outdated "Not built yet (Phase 3)" paragraph.

- [ ] **Step 8: Commit** the files above by path: `Upgrade to Electron 45 and patch ws`

Publishing a release is a separate decision for the owner.
