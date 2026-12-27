# Stage 2: Results Page, Ranking and Outside Sources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Status: approved by the owner on 2026-12-27, including the six choices below.

**Goal:** Typing a search in any panel opens a Casement results page, with human-first results from Hacker News and Stack Exchange.

**Architecture:** Plain modules without Electron imports do the work: fetching sources, ranking, blocking and building the page. A thin layer serves the page at `casement://search/?q=...` in every panel session and keeps web pages away from it. Requests run in the main process for now; the separate process arrives with the index in stage 3.

**Tech Stack:** Electron 45, TypeScript, React 18, Vitest 3. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-26-human-first-search-design.md`, "Stage 2: results page, ranking and outside sources"

## Choices the owner approved

These are calls made while writing the plan. Changes 1 and 2 depart from the design.

1. **Up to five results from one Stack Exchange site or Hacker News, not two.** Until stage 3 there are only two sources, so a limit of two would leave many searches nearly empty. Every other site stays at two.
2. **Results that share fewer than half of the search's main words are dropped.** Live tests returned unrelated pages, such as a C++ question for "best way to clean cast iron".
3. **About 100 new searches a day with the default sites.** Stack Exchange allows 300 requests a day per network address (confirmed), and three sites use three per search. After that the page says so, and Hacker News still works.
4. **The AI blocklist covers about 1,100 sites, not 2,200.** The larger number counts each site twice, with and without `www.`.
5. **An open results tab is saved with the workspace, like any tab.** Its search words are therefore in the workspace file, and restoring the tab repeats the search. Searches still never appear in History.
6. **Boosted and blocked sites are kept by "Forget on exit".** They are choices, not traces of browsing. They can be removed in Settings.

## What the checks on 2026-12-27 showed

- Hacker News requires every word by default: "sourdough starter not rising" finds nothing. Adding `removeWordsIfNoResults=allOptional` finds good results plus noise, which change 2 removes.
- Stack Exchange `search/advanced` with `filter=withbody` returns the title, link, author, licence, date, answer count and text. Titles arrive HTML-escaped.
- `casement://` works in Electron 45 for loading, back, `GET` and `POST` forms, and a 303 redirect.
- **Without protection, any web page can start a search** through a hidden image, script, stylesheet, frame, link, form or redirect. The rules in Task 4 stopped each of these in a trial.

## Global Constraints

- Work on a new branch, `stage-2-search`, from `main`. Do not push.
- Leave the existing uncommitted `.gitignore` change alone: commit by path.
- Every behaviour gets a test that fails first. Tests never use the network.
- Live runs always use `--user-data-dir=<temporary folder>` outside `%APPDATA%`, and are driven over CDP, never by real keyboard or mouse input.
- Source text is untrusted: reduce it to plain text, then escape it. Result links must be `http` or `https`.
- The results page has no scripts and no access to the app's internal controls.
- Outside sources get the search words only: no cookies, no identifiers, `User-Agent: Casement`.
- Searches are not logged, including in error messages.
- A source that fails or takes over 3 seconds is skipped with a note.
- Labels state facts only. No label says "human-written" or "guaranteed".
- Not in this stage: index, feeds, "Personal site" label, the 1.3 index multiplier, index settings, separate process.

## Review Focus

1. **Searches in languages without spaces, such as Chinese:** results are not all dropped by the word check. (Task 1)
2. **Titles or searches containing `<script>` or `&amp;`:** shown as text, once, not doubly escaped. (Tasks 1 and 3)
3. **An existing user who never opened Settings:** they keep Google, including on their second start. (Task 5)
4. **Boost or Block pressed on an old page, or twice:** nothing changes by accident, and the page explains. (Task 3)
5. **A site sends a visitor to `casement://search` through a redirect after they click its result:** no search runs. (Task 4)

## Files

| File in `src/main/search/` (all new) | Responsibility |
|---|---|
| `types.ts` | Shapes shared by the modules below |
| `text.ts` | HTML to plain text, escaping, word matching |
| `rank.ts` | Merging, multipliers, limits; all tuning values |
| `blocklist.ts`, `ai-blocklist.txt` | Parsing and matching the blocklist; the shipped copy |
| `sources.ts` | Hacker News and Stack Exchange, time limit, daily allowance, memory |
| `page.ts` | Results page HTML and its security headers |
| `service.ts` | Handles a page request from start to finish |
| `guard.ts` | Who may open `casement://` |
| `install.ts` | The only file here that imports Electron |

Also changed: `src/main/index.ts`, `settings.ts`, `security/harden.ts`, `workspace/Tab.ts`, `src/shared/types.ts`, `workspaceStore.ts`, `SettingsModal.tsx`, `AboutModal.tsx`, `README.md`. New: `src/main/settingsDefaults.ts`. Tests sit beside the code as `*.test.ts`.

---

### Task 1: Text, ranking and blocking

**Files:**
- Create: `types.ts`, `text.ts`, `rank.ts`, `blocklist.ts`, `ai-blocklist.txt`, `text.test.ts`, `rank.test.ts`, `blocklist.test.ts`

**Interfaces:**
- Produces:

```ts
// types.ts
export interface SourceResult {
  url: string; title: string; snippet: string   // plain text
  kind: 'discussion' | 'link'                   // discussion = has replies
  date: number | null                           // epoch ms
  facts: string[]                               // e.g. ['Asked 2017', '2 answers']
  credit: { text: string; url: string }         // names and links the source
  siteLimit: 2 | 5
}
export interface SitePrefs { boosted: string[]; blocked: string[] }
export interface RankedResult extends SourceResult { site: string; boosted: boolean }
// text.ts
export function toPlainText(html: string): string
export function escapeHtml(text: string): string
export function mainWords(query: string): string[]
export function matchShare(words: string[], text: string): number  // 0 to 1
// blocklist.ts
export function parseBlocklist(raw: string): Set<string>
export function matchesSite(host: string, sites: Iterable<string>): boolean
// rank.ts
export function rank(query: string, lists: SourceResult[][], prefs: SitePrefs, aiSites: Set<string>): RankedResult[]
```

- [ ] **Step 1: Create the branch**

```bash
git switch -c stage-2-search
```

- [ ] **Step 2: Write the failing tests**

`text.test.ts`:

```ts
expect(toPlainText('<p>Tom &amp; Jo&#39;s <b>loaf</b></p>\n<p>x</p>')).toBe("Tom & Jo's loaf x")
expect(toPlainText('&lt;script&gt;')).toBe('<script>')
expect(toPlainText('&amp;lt;')).toBe('&lt;')          // decoded once only
expect(escapeHtml(`<a href="x">'&`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;')
expect(mainWords('Best way to clean cast iron')).toEqual(['clean', 'cast', 'iron'])
expect(mainWords('to be or not to be')).toEqual(['to', 'be', 'or', 'not'])  // only common words: keep them
expect(matchShare(['memory', 'leak'], 'Fixing leaks in C')).toBe(0.5)
expect(matchShare(['art'], 'How to start')).toBe(0)   // matches word beginnings only
expect(matchShare(['c'], 'Cats and dogs')).toBe(0)    // one letter must be the whole word
expect(mainWords('酵母作り方')).toEqual(['酵母', '母作', '作り', 'り方'])
expect(matchShare(mainWords('酵母作り方'), '天然酵母の作り方')).toBe(0.75)
```

`blocklist.test.ts`: `0.0.0.0 www.a.com` and `0.0.0.0 a.com` give one entry; comments, blank lines and CRLF are ignored; `matchesSite('blog.a.com', ['a.com'])` is true; `matchesSite('nota.com', ['a.com'])` is false; the shipped file parses to more than 1,000 sites.

`rank.test.ts`, one test each:
- Merging: with equal matches, rank 1 of each list comes before rank 2 of any list.
- A boosted result at rank 4 beats a plain one at rank 1; at rank 8 it does not.
- A rank 2 result matching half the words, but boosted, old and a discussion, stays below a rank 1 result matching all of them.
- `Date.UTC(2022, 10, 29)` gets the date multiplier; `Date.UTC(2022, 10, 30)` and `null` do not.
- A result matching under half the main words is dropped.
- AI-listed sites are removed, unless boosted. A site the user blocked is always removed, even if boosted.
- `siteLimit` 2 and 5 are enforced per site, ignoring `www.`.
- The same address differing only by `http`/`https`, `www.`, `#part`, a final slash or `utm_*` appears once, with both scores added.
- `javascript:`, `file:` and unparseable links are dropped.

- [ ] **Step 3: Run them and see them fail**

Run: `npx vitest run src/main/search`
Expected: FAIL, modules not found

- [ ] **Step 4: Implement**

`ai-blocklist.txt` is the unmodified `noai_hosts.txt` from `laylavish/uBlockOrigin-HUGE-AI-Blocklist` (CC0). `rank.ts` starts with the tuning values:

```ts
export const TUNING = {
  perSource: 20,
  rankOffset: 10,
  minMatch: 0.5,
  beforeAi: Date.UTC(2022, 10, 30), // ChatGPT's release
  old: 1.2,
  discussion: 1.1,
  boosted: 1.5
}
// score = matchShare(title + snippet) / (rankOffset + rank) * multipliers; rank starts at 1
```

Words: lower-case, split on anything but letters, digits, `+` and `#`, drop repeats, and strip a final `s` from words over three letters. Remove these common words unless nothing would be left: `a an and are as at be best by can do does for from get how i in is it my not of on or that the this to vs was way what when where which who why will with you your`. A word matches when any word in the text starts with it; a one-letter word must match a whole word. Chinese, Japanese and Thai are written without spaces, so runs of those letters are cut into overlapping pairs, which match anywhere in the text.

- [ ] **Step 5: Run the tests**

Run: `npx vitest run src/main/search && npm run typecheck`
Expected: PASS, clean

- [ ] **Step 6: Commit** the new files by path as "Add search ranking and blocking".

---

### Task 2: Outside sources

**Files:**
- Create: `sources.ts`, `sources.test.ts`

**Interfaces:**
- Consumes: `SourceResult`, `toPlainText`
- Produces:

```ts
export type FetchLike = (url: string, init: { signal: AbortSignal }) => Promise<Response>
export interface SourceChoice { hackerNews: boolean; stackExchangeSites: string[] } // empty = off
export interface SourceOutcome { lists: SourceResult[][]; notes: string[] }
export class Sources {
  constructor(fetch: FetchLike, now?: () => number)
  search(query: string, choice: SourceChoice): Promise<SourceOutcome>  // never rejects
}
```

- [ ] **Step 1: Write the failing tests**, using small made-up replies shaped like the real ones:
- Hacker News request: `https://hn.algolia.com/api/v1/search` with `tags=story`, `hitsPerPage=20`, `removeWordsIfNoResults=allOptional` and the encoded query.
- A story with a `url` links there; one without links to `https://news.ycombinator.com/item?id=<objectID>`, with `siteLimit` 5. Its credit, "Hacker News", always links to the item.
- 83 comments: `kind` is `discussion`, facts are `['Shared 2025', '83 comments']`. No comments: `kind` is `link`, and the comment fact is left out. Unanswered Stack Exchange questions work the same way. "Shared" is used because the date is when it was posted there, not when it was written.
- Stack Exchange request: `https://api.stackexchange.com/2.3/search/advanced` with `order=desc`, `sort=relevance`, `pagesize=20`, `filter=withbody`, `site` and `q`; one request and one list per site.
- Its facts are `['Asked 2017', '2 answers']`, and its credit is `Bonnie on cooking.stackexchange.com, CC BY-SA 3.0`, linking to the question. A missing owner gives `cooking.stackexchange.com, CC BY-SA 3.0`.
- Snippets are plain text of at most 300 characters.
- With fake timers, a source silent for 3,000 ms is aborted. The rest are returned with the note `Hacker News did not respond. Showing everything else.`
- An HTTP error, invalid JSON or a missing `items`/`hits` gives the same note. Several Stack Exchange failures give one note.
- `quota_remaining: 0` or `error_name: 'throttle_violation'` gives `Stack Exchange's daily limit is used up. Try again tomorrow.` No more requests go there for 24 hours. A remembered search still works.
- `backoff: 10` stops Stack Exchange requests for 10 seconds, with the note `Stack Exchange asked for a short pause. Try again in a moment.`
- An unknown site gives `Stack Exchange has no site called "nosuch".`
- The same search twice makes one request per source, also when both run at once. Failures are not remembered. The 101st remembered entry pushes out the oldest.

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/main/search/sources.test.ts`
Expected: FAIL, module not found

- [ ] **Step 3: Implement `Sources`.** Remember promises by source, site and trimmed lower-case query, in memory only.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run src/main/search && npm run typecheck`
Expected: PASS, clean

- [ ] **Step 5: Commit** both files as "Search Hacker News and Stack Exchange".

---

### Task 3: The results page

**Files:**
- Create: `page.ts`, `page.test.ts`, `service.ts`, `service.test.ts`

**Interfaces:**
- Consumes: `rank`, `Sources`, `escapeHtml`
- Produces:

```ts
// page.ts
export interface PageModel {
  query: string; results: RankedResult[]; notes: string[]; code: string
  notice: { text: string; undoSite: string } | null
}
export function renderPage(model: PageModel): string
export const PAGE_HEADERS: Record<string, string>
// service.ts
export interface SearchDeps {
  sources: Pick<Sources, 'search'>
  choice(): SourceChoice
  prefs(): SitePrefs
  setPrefs(next: SitePrefs): void
  aiSites(): Set<string>
}
export function createSearchHandler(deps: SearchDeps): (request: Request) => Promise<Response>
```

- [ ] **Step 1: Write the failing page tests**
- A query, title, snippet, fact, credit and note each containing `<script>"'&` appear escaped, and the page contains no `<script`.
- Each result shows, in order: linked title, site, snippet, facts, "You boosted this" if so, credit, and the Boost and Block buttons. A boosted site's button reads "Remove boost".
- "Search Google instead" links to `https://www.google.com/search?q=` plus the encoded query.
- No results: `No results for "x".` followed by the Google link.
- An empty query shows only the search box, focused with `autofocus`.
- `<title>` is `x - Casement search`, or `Casement search` when empty.
- `PAGE_HEADERS` is exactly:

```ts
{
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; form-action casement:; frame-ancestors 'none'; base-uri 'none'"
}
```

- [ ] **Step 2: Write the failing service tests**
- `GET casement://search/?q=a+b` searches for `a b`. The query is trimmed and cut at 300 characters. An empty one makes no source calls.
- Any other host or path gives 404. Other methods give 405.
- `POST casement://search/rate` with `code`, `action` (`boost`, `block` or `clear`) and `site` updates the preferences and gives a 303 to `casement://search/?q=<encoded>`.
- Boosting a blocked site unblocks it, and the reverse. `clear` removes it from both.
- After a block, the next page for that search shows `Blocked example.com.` with an Undo button, once.
- A code works once, and only for sites on its own page (or the Undo site). A used, unknown or missing code changes nothing and shows `This page is out of date. Please search again.`
- Only the newest 200 codes are kept.
- If something throws, the page shows `Something went wrong with this search.` and the Google link.

- [ ] **Step 3: Run them and see them fail**

Run: `npx vitest run src/main/search/page.test.ts src/main/search/service.test.ts`
Expected: FAIL, modules not found

- [ ] **Step 4: Implement both.** Codes are `randomBytes(16).toString('hex')`. Colours come from `tailwind.config.js`: background `#141519`, cards `#1b1d23`, borders `#2e323d`, links `#6d8cff`, text `#e2e8f0`. One column, at most 720px wide, usable at 320px. Buttons and links have a visible focus outline. The search form is a `GET` to `casement://search/`.

- [ ] **Step 5: Run the tests**

Run: `npx vitest run src/main/search && npm run typecheck`
Expected: PASS, clean

- [ ] **Step 6: Commit** the four files as "Build the search results page".

---

### Task 4: Open the page in panels, and keep web pages out

**Files:**
- Create: `guard.ts`, `guard.test.ts`, `install.ts`
- Modify: `src/main/index.ts`, `src/main/security/harden.ts` (`hardenSession`), `src/main/workspace/Tab.ts` (`wireEvents`, `load`), `src/main/workspace/Tab.test.ts`

**Interfaces:**
- Consumes: `createSearchHandler`, `Sources`, `parseBlocklist`
- Produces:

```ts
// guard.ts
export const isSearchPage: (url: string) => boolean          // scheme is casement:
export class SearchGuard {
  appNavigation(): void                                      // the app itself loads an address
  allowNavigate(from: string, to: string): boolean
  allowRedirect(to: string): boolean
}
// install.ts
export function registerSearchScheme(): void                 // before app ready
export function installSearch(ses: Session): void            // once per panel session
```

- [ ] **Step 1: Write the failing tests** for `SearchGuard`:
- From a results page to a results page: allowed, and a redirect to `casement:` right after it is allowed.
- From `https://evil.test` or `about:blank` to `casement:`: refused.
- From a results page to `https://evil.test`, then a redirect to `casement:`: refused.
- After `appNavigation()`, a redirect to `casement:`: refused.
- Redirects to `http(s)` are always allowed.

In `Tab.test.ts`: `will-navigate` to `casement:` from a web page is prevented, and from a results page is not; `will-frame-navigate` in a subframe and `window.open` to `casement:` are refused.

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/main/search/guard.test.ts src/main/workspace/Tab.test.ts`
Expected: FAIL

- [ ] **Step 3: Implement**
- `registerSearchScheme` registers `casement` with `{ standard: true, secure: true }` and nothing else. `index.ts` calls it at the top level, since it has no effect once the app is ready.
- `installSearch` calls `ses.protocol.handle('casement', handler)`, with one handler shared by all panels. `hardenSession` calls it.
- In `hardenSession`, the `onBeforeRequest` filter becomes `['<all_urls>', 'casement://*/*']`; `<all_urls>` alone does not cover `casement:`. A `casement:` request that is not `mainFrame` is cancelled, whatever the tracker setting.
- `Tab` holds a `SearchGuard`, calls `appNavigation()` in `load`, and checks it in `will-navigate`, `will-frame-navigate` (main frame) and a new `will-redirect` handler. `isPageNavigationAllowed` stays unchanged, so pop-ups remain refused.
- Requests to sources go through `session.fromPartition('casement-search')`, which is in memory only, with `credentials: 'omit'` and `User-Agent: Casement`.
- Until Task 5, `choice()` returns Hacker News plus `['stackoverflow', 'superuser', 'cooking']`, and preferences live in memory.
- The blocklist is imported with `?raw`, so it needs no packaging change. TypeScript needs a `declare module '*?raw'` in a new `src/main/raw.d.ts`. When a search runs and the saved copy is over 7 days old or missing, fetch `https://raw.githubusercontent.com/laylavish/uBlockOrigin-HUGE-AI-Blocklist/main/noai_hosts.txt` in the background. Save it with `writeFileAtomic` as `ai-blocklist.txt` in the profile only if it is under 5 MB and has at least 500 sites. After a failure, wait a day. People who never use Casement search never make this request.

- [ ] **Step 4: Run all tests, typecheck and build**

Run: `npm test && npm run typecheck && npm run build`
Expected: PASS, clean

- [ ] **Step 5: Check in the real app**, in a temporary profile, with a local test server as the hostile site:
- Typing `casement://search/?q=electron+memory+leak` shows results. Back, forward, reload and putting the tab to sleep work.
- Boost, Block and Undo work.
- From the hostile page, none of these reach the search handler: image, script, stylesheet, frame, `fetch`, link, form, `window.open`, `location`, HTTP redirect.
- A search is absent from `history.json`, and the console shows no search words.

- [ ] **Step 6: Commit** by path as "Open the results page in panels".

---

### Task 5: Settings and defaults

**Files:**
- Create: `src/main/settingsDefaults.ts`, `src/main/settingsDefaults.test.ts`
- Modify: `src/shared/types.ts`, `src/main/settings.ts`, `src/main/index.ts`, `src/main/search/install.ts`, `src/renderer/src/store/workspaceStore.ts` (`openSettings`), `SettingsModal.tsx`, `AboutModal.tsx`

**Interfaces:**
- Produces:

```ts
export type SearchEngine = 'casement' | 'google' | 'duckduckgo' | 'bing'
// added to AppSettings
searchHackerNews: boolean        // true
searchStackExchange: boolean     // true
stackExchangeSites: string[]     // ['stackoverflow', 'superuser', 'cooking']
boostedSites: string[]           // []
blockedSites: string[]           // []
// settingsDefaults.ts
export function initialSettings(raw: string | null, profileInUse: boolean): { settings: AppSettings; save: boolean }
export function cleanSettings(next: AppSettings): AppSettings
```

- [ ] **Step 1: Write the failing tests**
- No settings file and no profile in use: engine `casement`, new tab `casement://search/`, `save` true.
- No settings file, but a profile in use: Google for both, `save` true.
- A file without the new fields keeps its engine and new tab page, and gains the new fields' defaults.
- An unreadable file: Google defaults, `save` false, so the file is not overwritten at startup.
- `cleanSettings` keeps the existing number limits. It also lower-cases site names, removes `www.`, duplicates and invalid names, and keeps at most five Stack Exchange sites, matching `/^[a-z0-9.-]+$/`.

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/main/settingsDefaults.test.ts`
Expected: FAIL, module not found

- [ ] **Step 3: Implement**
- "In use" means `workspace.json` exists. `index.ts` calls `getSettings()` straight after `migrateUserData()`, before a window can save one. Saving the choice at once is what keeps the second start the same as the first.
- Move the defaults and limits from `settings.ts` to the new file. Add `casement: 'casement://search/?q='` to `SEARCH_URLS`.
- `install.ts` now reads its choices from `getSettings()` and saves preferences through `setSettings()`.
- `openSettings` reloads the settings first, since Boost and Block change them outside the window's own copy.

- [ ] **Step 4: Build the Settings section.** "Casement (human-first)" becomes the first search engine choice. A new "Casement search" section follows "Browsing":

| Row | Control | Hint |
|---|---|---|
| Hacker News | Toggle | Sends your search words and network address to hn.algolia.com. |
| Stack Exchange | Toggle | Sends your search words and network address to api.stackexchange.com. |
| Stack Exchange sites | Removable names plus an add box | Up to five. Each uses one of about 300 free requests a day. |
| Boosted sites | Removable list | Shown higher, and never hidden by the AI blocklist. |
| Blocked sites | Removable list | Never shown in Casement search. |

Below it: "No cookies or account details are sent. Searches are not added to History, but an open results tab is saved with its workspace."

On the About screen, above the licence list: "AI-site blocklist: HUGE AI Blocklist by laylavish (CC0)."

- [ ] **Step 5: Run everything**

Run: `npm test && npm run typecheck && npm run build`
Expected: PASS, clean

- [ ] **Step 6: Check in the real app**, each in its own temporary profile:
- New profile: a new tab opens the search page, and typed words search with Casement. Still true after a restart.
- A profile with a `workspace.json` but no settings: Google, also after a restart.
- Turning a source off stops requests to it. Block a site on the page, open Settings, and remove it there.

- [ ] **Step 7: Commit** by path as "Add Casement search to Settings".

---

### Task 6: Finish the stage

**Files:**
- Modify: `README.md`

- [ ] **Step 1:** Add a short README section: what Casement search is, its two sources, what is sent to them, and the daily allowance.
- [ ] **Step 2:** Package to a temporary folder, not `release/`: `npm run prepackage`, then `npx electron-builder --dir -c.directories.output=<temporary folder>`. Remove `resources/app-update.yml`, then start it with a temporary profile. A search shows results, and an AI-listed site is absent.
- [ ] **Step 3:** Turn the network off for the app through CDP. A search shows the notes and the Google link within 4 seconds, and browsing stays responsive.
- [ ] **Step 4:** Run `npm test && npm run typecheck && npm run build`. Expected: PASS, clean.
- [ ] **Step 5:** Commit as "Describe Casement search in the README".
- [ ] **Step 6:** Ask the owner for 20 real searches. Tune only `TUNING` in `rank.ts` from their answers, rerun the tests, and commit.

The stage is done when the owner has tried those searches. Merging, pushing and releasing are separate decisions for the owner.
