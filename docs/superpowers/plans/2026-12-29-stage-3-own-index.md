# Stage 3: The App's Own Index Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Status: approved by the owner on 2026-12-29, with the eight choices below, and built. The 30-search trial ran on 3,925 feeds rather than 5,000.

**Goal:** Casement search also finds posts from about 47,500 personal sites, using an index that is built and searched on the user's computer.

**Architecture:** A separate Electron utility process visits feeds one at a time, stores their posts in one SQLite file and answers searches. The main process decides when it may run, restarts it after a crash, and passes its results to the existing ranking as one more list. Feed reading, address checks, storage and scheduling are plain modules without Electron imports.

**Tech Stack:** Electron 45 (Node 24, `node:sqlite` with FTS5), TypeScript, Vitest 3, `sax` 1.8.1.

**Spec:** `docs/superpowers/specs/2026-12-26-human-first-search-design.md`, "The index: size and limits" and "How it is built"

## Choices for the owner

Choices 1 to 5 depart from the design or add to it.

1. **The disk limit is 1 GB, not 2 GB, and indexing also stops when the drive has under 2 GB free.** A complete index should take about 0.7 GB. The owner's drive had 3.1 GB free on 2026-12-29.
2. **Indexing stays off while Windows uses a proxy.** The address checks need direct connections, which would go around the proxy. Settings gives the reason. VPN apps that do not set a proxy are unaffected.
3. **Searches in Chinese, Japanese or Thai skip the index.** It cannot split those languages into words. Outside sources still answer.
4. **"Delete index" also pauses indexing.** Otherwise it would start filling again at once.
5. **Hacker News and each Stack Exchange site keep up to five results.** Stage 2 raised this from two until the index existed, but the index takes weeks to fill. Personal sites get two.
6. **One package becomes part of the app: `sax`,** which reads the feeds. The project already uses it for packaging. `@types/sax` is added for development only.
7. **Nothing happens until Casement is the chosen search engine.** People who still use Google get no index and no downloads.
8. **"Forget on exit" keeps the index.** It holds public posts, not traces of browsing.

## What the checks on 2026-12-29 showed

| Check | Result |
|---|---|
| `node:sqlite` with FTS5 in an Electron 45 utility process | Works (SQLite 3.54.1), so `better-sqlite3` is not needed |
| Vitest and electron-vite with `node:sqlite`, `sax` and a second entry file | Work, unpackaged |
| Site list | 47,517 feeds on 46,954 hosts, 1.6 MB; a few lines hold two addresses |
| 300 feeds sampled evenly | 268 read (89%); 20 of the 32 misses were timeouts |
| Download per feed, compressed | about 68 KB, so about 140 MB a day at the default speed |
| Posts kept per feed, at most 20 | 12.5 on average, so about 530,000 in all |
| Reading a feed | 3 ms on average, 44 ms at worst |
| Posts dated before ChatGPT's release | 48% |
| Search on 299,000 posts, 60% of words required | 11 to 34 ms for ordinary searches; 173 and 321 ms for searches made only of very common words |
| The same, any word enough | 64 to 268 ms, so this is not used |
| Saving one feed's posts | 0.6 ms typically, 2.3 s at worst, so a search can rarely wait that long |

The large index repeated the sample's 7,200 posts, so real speeds may differ. Task 7 measures again.

## Global Constraints

- Work on branch `stage-3-index`, from `main`, in a separate worktree. Do not merge, push, tag or release.
- Leave the existing uncommitted `.gitignore` change and `.claude/` alone: commit by path.
- Every behaviour gets a test that fails first. Tests never use the network: use saved feed text, a local server on 127.0.0.1 or fakes.
- Live runs always use `--user-data-dir=<temporary folder>` outside `%APPDATA%`, driven over CDP, never by real keyboard or mouse input.
- Searches never leave the computer through the index, and are not logged, including in error messages and crash output.
- Feed text is untrusted: reduce it to plain text, then escape it. Links must be `http` or `https`.
- The fetcher refuses private and local network addresses, checked on the address actually connected to, including after a redirect.
- Requests carry `User-Agent: Casement` and no cookies. One feed request at a time, at least 2 seconds apart.
- Limits: 20 posts per feed (10 newest, 10 oldest); 1,500 characters of text per post; 5 MB per feed after decompression; 12 seconds per feed; 500, 2,000 (default) or 5,000 feeds a day.
- Labels state facts only: "Personal site", "Published 2016". No label says "human-written".
- If the index fails, outside sources still answer.

## Review Focus

1. **The computer is offline, or wakes from sleep before Wi-Fi is back:** feeds are not marked as failing. (Task 4)
2. **A listed site redirects to, or its name points at, `192.168.1.1`:** no connection is made. (Task 2)
3. **The index file is damaged, or the app is killed while saving:** Casement starts, search works, and a damaged index is rebuilt. (Tasks 3 and 5)
4. **A feed lists its posts with relative links, no dates, or a date in the future:** links work and no false year is shown. (Task 1)
5. **A post matches in its text, but not in the first 300 characters:** it is found, and the excerpt shows the matching part. (Tasks 3 and 6)

## Files

| File in `src/main/search/index/` (all new) | Responsibility |
|---|---|
| `feed.ts` | Feed bytes to posts; choosing which 20 to keep |
| `fetchFeed.ts` | Safe download with limits, redirects and "only if changed" |
| `store.ts` | The SQLite file: feeds, posts, search, size |
| `siteList.ts` | Reading and refreshing Kagi's Small Web list |
| `crawler.ts` | Which feed is next, pace, retries, stopping |
| `messages.ts` | Message types between the two processes |
| `process.ts` | Entry file of the utility process; wires the modules above |
| `client.ts` | Main-process side: start, restart, search, status |
| `conditions.ts` | Whether indexing may run now, and if not why |

Also changed: `electron.vite.config.ts`, `package.json`, `package-lock.json`, `src/main/search/{types,rank,text,service,page,install}.ts`, `src/main/{index,settingsDefaults}.ts`, `src/shared/types.ts`, `src/preload/index.ts`, `workspaceStore.ts`, `SettingsModal.tsx`, `AboutModal.tsx`, `README.md`. Tests sit beside the code as `*.test.ts`.

---

### Task 1: Reading feeds

**Files:** Create `index/feed.ts`, `index/feed.test.ts`. Modify `text.ts`, `text.test.ts`, `package.json`, `package-lock.json`.

**Interfaces:**
- Consumes: `toPlainText(html: string): string`
- Produces:

```ts
export interface Post { url: string; title: string; text: string; date: number | null } // epoch ms
export function readFeed(body: Uint8Array, contentType: string, feedUrl: string, now: number): Post[]
export function choosePosts(posts: Post[]): Post[]   // at most 20
```

- [ ] **Step 1:** `npm install sax@1.8.1` and `npm install -D @types/sax`. Expected: `package.json` gains these two and nothing else; `npm ls sax` shows one version.
- [ ] **Step 2: Failing tests** for `toPlainText`: the contents of `<script>` and `<style>` are dropped, and words around them stay separate.
- [ ] **Step 3: Failing tests** for `readFeed`, on short feeds written in the test:
  - RSS 2.0, Atom and RSS 1.0 each give title, link, text and date. Atom uses `rel="alternate"` or no `rel`, not `rel="self"` or `"enclosure"`.
  - The full text (`content:encoded`, `content`) wins over a summary, and is cut at 1,500 characters without splitting an emoji.
  - `published` wins over `updated`. No date, an unreadable date, or one more than a day after `now` gives `null`.
  - `/posts/1` in a feed at `https://a.example/feed.xml` becomes `https://a.example/posts/1`. `gopher:`, `javascript:` and missing links drop the post. An RSS `guid` serves as the link only if it is an `http` address and not marked `isPermaLink="false"`.
  - ISO-8859-1 text is read correctly, whether named in the content type or the XML declaration. An unknown name falls back to UTF-8.
  - A feed cut off halfway gives the posts before the cut. HTML or empty input gives `[]`. A custom entity such as `&lol;` is not expanded.
- [ ] **Step 4: Failing tests** for `choosePosts`: 20 or fewer are all kept; of 30 dated posts, the 10 newest and 10 oldest; two with the same address count once; undated posts keep feed order, first being newest.
- [ ] **Step 5: Implement.** Use `sax` in non-strict mode with `lowercase: true`; clear `parser.error` and `resume()` on errors.
- [ ] **Step 6:** Run `npm test && npm run typecheck`. Expected: PASS. Commit as "Read posts from RSS and Atom feeds".

---

### Task 2: Fetching safely

**Files:** Create `index/fetchFeed.ts`, `index/fetchFeed.test.ts`.

**Interfaces:**
- Produces:

```ts
export type FetchResult =
  | { kind: 'ok'; body: Buffer; contentType: string; etag: string | null; lastModified: string | null; finalUrl: string }
  | { kind: 'unchanged' }
  | { kind: 'slow-down'; retryAfterMs: number | null }  // 429 or 503
  | { kind: 'failed'; network: boolean }                // network: no reply at all
export interface FetchOptions {
  etag?: string | null; lastModified?: string | null
  maxBytes?: number                                      // 5 MB
  timeLimitMs?: number                                   // 12_000
  allowAddress?: (ip: string) => boolean                 // isPublicAddress
}
export function isPublicAddress(ip: string): boolean
export function fetchFeed(url: string, options?: FetchOptions): Promise<FetchResult>
```

- [ ] **Step 1: Failing tests** for `isPublicAddress`. False for `127.0.0.1`, `10.1.2.3`, `172.16.0.1`, `192.168.1.1`, `169.254.169.254`, `100.64.0.1`, `0.0.0.0`, `224.0.0.1`, `255.255.255.255`, `::1`, `::`, `fe80::1`, `fc00::1`, `ff02::1`, `::ffff:192.168.1.1`, `64:ff9b::c0a8:101` and text that is not an address. True for `93.184.215.14`, `172.32.0.1` and `2606:4700::1111`.
- [ ] **Step 2: Failing tests** for `fetchFeed` against a local server. `allowAddress` lets it be reached; the refusal tests use the default and assert that the server saw no connection.
  - `localhost`, `127.0.0.1`, `[::1]` and `2130706433` as hosts are refused. So is a public-looking first hop that redirects to a refused one.
  - Up to five redirects are followed, relative ones included. A sixth, or one to `file:`, fails.
  - gzip and brotli are read. The size limit counts bytes after decompression, so a small file that expands past it fails.
  - `If-None-Match` and `If-Modified-Since` are sent when known; 304 gives `unchanged`.
  - 429 and 503 give `slow-down`, with `Retry-After` read as seconds or as a date.
  - A reply that stalls halfway fails at the time limit, and the socket is closed.
  - The request has `User-Agent: Casement`, and no cookie, also after a reply that set one.
- [ ] **Step 3: Implement** with `node:http` and `node:https`. Check in the request's `lookup` function, so that the checked address is the one connected to; check hosts that are already addresses separately, as `lookup` is not called for them. Use `net.BlockList` for the ranges.
- [ ] **Step 4:** Run `npm test && npm run typecheck`. Expected: PASS. Commit as "Fetch feeds without reaching the local network".

---

### Task 3: The index file

**Files:** Create `index/store.ts`, `index/store.test.ts`. Modify `rank.ts`, `rank.test.ts`, `types.ts`.

**Interfaces:**
- Consumes: `Post`, `choosePosts` (Task 1); `mainWords(query)`; `TUNING`
- Produces:

```ts
// types.ts: SourceResult.kind gains 'personal', and SourceResult gains:
/** What to judge the match by when it is more than the snippet. Never shown. */
fullText?: string
// rank.ts
export function matchOf(words: string[], result: Pick<SourceResult, 'title' | 'snippet' | 'fullText'>): number
// TUNING gains personal: 1.3
// store.ts
export interface FeedRow { id: number; url: string; etag: string | null; lastModified: string | null; failures: number }
export interface FeedVisit { etag?: string | null; lastModified?: string | null; failures: number; nextAt: number }
export class IndexStore {
  static open(file: string): IndexStore                 // rebuilds a damaged or outdated file
  setFeeds(urls: string[]): void                        // adds new ones, removes missing ones with their posts
  nextFeed(now: number): FeedRow | null
  save(feedId: number, posts: Post[] | null, visit: FeedVisit): void   // null keeps the posts
  search(query: string): SourceResult[]                 // best 20
  counts(): { feeds: number; visited: number; posts: number; bytes: number }   // visited: tried at least once
  getMeta(key: string): string | null
  setMeta(key: string, value: string): void
  close(): void
}
```

- [ ] **Step 1: Failing tests** for ranking: `matchOf` gives half the title's share plus half the share in title and `fullText`, or in title and snippet without it; `rank` uses it. A personal site's result gets the 1.3.
- [ ] **Step 2: Failing tests** for the store, with files in a temporary folder:
  - Saved posts survive closing and reopening. A second visit adds new posts, updates changed ones, and keeps old ones that left the feed, still 20 at most by `choosePosts`.
  - `setFeeds` keeps what is known about feeds that stay. A removed feed's posts are no longer found.
  - `nextFeed`: feeds never visited come first, in an order that is random but fixed per feed, then those whose `nextAt` has passed, oldest first; otherwise `null`.
  - Search: "rust" finds "rusting". With three words, two are enough; with two, both are needed. A title match comes before a text match. `"`, `*`, `NEAR`, `AND` and `c++` in a search never throw. Only spaceless words (`酵母`) or no words give `[]`.
  - A match 1,000 characters into the text is found, and its snippet of at most 300 characters contains the word.
  - A result has kind `personal`, facts `['Personal site', 'Published 2016']` (no year without a date), credit `Small Web list` linking to `https://github.com/kagisearch/smallweb`, and site limit 2.
  - A file of random bytes, and one with another `user_version`, are replaced by an empty index. A file that is merely locked is not deleted: `open` throws.
- [ ] **Step 3: Implement.** Tables `feeds`, `posts` (with the full 1,500 characters) and `meta`, plus:

```sql
CREATE VIRTUAL TABLE words USING fts5(title, body, content='', contentless_delete=1, tokenize='porter unicode61')
```

  WAL mode, `synchronous=NORMAL`, one transaction per feed. Build the search from `mainWords`: use the six longest, quote each, and require every combination size of `ceil(minMatch × count)` words, as `("a" AND "b") OR ("a" AND "c") OR ("b" AND "c")`. Order by `bm25(words, 4, 1)`, take 60, drop those whose `matchOf` is under `TUNING.minMatch`, and return 20.
- [ ] **Step 4:** Run `npm test && npm run typecheck`. Expected: PASS. Commit as "Store and search posts in a local index".

---

### Task 4: The site list and the schedule

**Files:** Create `index/siteList.ts`, `index/crawler.ts` and their tests.

**Interfaces:**
- Consumes: `fetchFeed`, `readFeed`, `IndexStore`
- Produces:

```ts
export function parseSiteList(text: string): string[]
export type StopReason = 'daily-limit' | 'index-full' | 'drive-full' | 'offline' | 'up-to-date' | 'no-list'
export class Crawler {
  constructor(deps: { store: IndexStore; fetch: typeof fetchFeed; now(): number; freeBytes(): number; onChange(): void })
  configure(options: { run: boolean; perDay: number }): void   // run false stops after the current feed
  readonly stopped: StopReason | null
}
```

- [ ] **Step 1: Failing tests** for `parseSiteList`: two addresses on one line both count; blank lines, comments, repeats and anything but `http` or `https` are left out.
- [ ] **Step 2: Failing tests** for `Crawler`, with fake timers and a fake fetch:
  - The list is fetched first and again after 7 days. One with fewer than 20,000 feeds is refused and the old one kept. A failed fetch is retried after a day, or after an hour if there is no list yet.
  - Never two requests at once, and at least 2 seconds between them.
  - It stops at `perDay` with `daily-limit` and continues on the next local day. The count survives a restart. Raising the speed continues at once.
  - A success or `unchanged` is due again in 30 days. Failures are retried after 1, 2, 4 and 8 days, and from the fifth in a row after 30. A success resets the count.
  - `slow-down` waits as asked, between 1 hour and 30 days (1 day if not said), and is not a failure.
  - Five `network: true` failures in a row on different feeds mean `offline`: none of the five is counted as a failure, and it tries again after 15 minutes.
  - At 1 GB (`index-full`) or with under 2 GB free (`drive-full`) it stops, checks again hourly, and searching still works.
  - One feed that makes the reader throw counts as a failure and does not stop the rest.
- [ ] **Step 3: Implement.** The list is `https://raw.githubusercontent.com/kagisearch/smallweb/main/smallweb.txt`, fetched with `fetchFeed`.
- [ ] **Step 4:** Run `npm test && npm run typecheck`. Expected: PASS. Commit as "Visit listed feeds at a gentle pace".

---

### Task 5: The separate process

**Files:** Create `index/messages.ts`, `index/process.ts`, `index/client.ts`, `index/conditions.ts`, and tests for the last two. Modify `electron.vite.config.ts` (second main input, `indexer`), `src/main/index.ts`, `search/install.ts`, `src/shared/types.ts`, `settingsDefaults.ts` and its test.

**Interfaces:**
- Consumes: `IndexStore`, `Crawler`
- Produces:

```ts
// shared/types.ts
export type IndexSpeed = 500 | 2000 | 5000
// AppSettings gains indexSpeed: IndexSpeed (2000) and indexPaused: boolean (false)
export type IndexPause = StopReason | 'paused' | 'battery' | 'proxy' | 'not-chosen' | 'failed'   // StopReason moves here
export interface IndexStatus { feeds: number; visited: number; posts: number; bytes: number; pause: IndexPause | null }
// conditions.ts
export function mayIndex(now: { engine: SearchEngine; paused: boolean; onBattery: boolean; proxied: boolean }): IndexPause | null
// client.ts
export class IndexClient {
  constructor(deps: { spawn(): IndexProcess; now(): number })
  configure(pause: IndexPause | null, perDay: IndexSpeed): void
  search(query: string): Promise<SourceResult[]>          // rejects after 3 s
  status(): IndexStatus
  onStatus(listener: (status: IndexStatus) => void): void
  deleteIndex(): Promise<void>
  stop(): void
}
```

- [ ] **Step 1: Failing tests** for settings: missing or unknown `indexSpeed` gives 2000, and a non-boolean `indexPaused` gives false.
- [ ] **Step 2: Failing tests** for `mayIndex`. The first that applies is given, in the order `not-chosen`, `paused`, `proxy`, `battery`; otherwise `null`.
- [ ] **Step 3: Failing tests** for `IndexClient`, with a fake process:
  - It does not start a process while `not-chosen` and no index file exists.
  - Answers reach the right search when they arrive out of order. A search with no answer in 3 seconds rejects, and a late answer is ignored.
  - After a crash, waiting searches reject at once, and the process restarts after 1, 5 and 30 seconds with its last configuration. A fourth crash within 10 minutes gives `failed` until the app restarts.
  - `deleteIndex` resolves once the files are gone, and the status is then all zeros.
- [ ] **Step 4: Implement.** The file is `search-index.db` in the profile folder. Start it with `utilityProcess.fork(join(__dirname, 'indexer.js'))`. Watch `powerMonitor` for battery changes, settings for changes, and `session.defaultSession.resolveProxy('https://example.org/')` at start and hourly: anything but `DIRECT` counts as a proxy. Stop the process on `will-quit`.
- [ ] **Step 5: Check in the real app** with a temporary profile: the process starts, feeds are visited, and a killed process restarts. Force-quit while it saves; the next start works and keeps the posts.
- [ ] **Step 6:** Run `npm test && npm run typecheck && npm run build`. Expected: PASS. Commit as "Run the index in its own process".

---

### Task 6: Results page and Settings

**Files:** Modify `search/{service,page,install}.ts` and tests, `src/preload/index.ts`, `src/shared/types.ts` (IPC names), `src/main/index.ts`, `workspaceStore.ts`, `SettingsModal.tsx`, `AboutModal.tsx`.

**Interfaces:**
- Consumes: `IndexClient`
- Produces:

```ts
// service.ts: SearchDeps gains
index: { search(query: string): Promise<SourceResult[]>; status(): IndexStatus }
// PageModel gains
indexLine: string | null
// preload
getIndexStatus(): Promise<IndexStatus>
onIndexStatus(listener: (status: IndexStatus) => void): () => void
deleteIndex(): Promise<void>
```

- [ ] **Step 1: Failing tests** for the service and page:
  - Index results are ranked with the outside ones, and all sources are asked at the same time.
  - An index without posts is not asked and does not count as a source. With both outside sources off, a filled index still answers.
  - A failing index gives "The index did not respond. Showing everything else." and the other results.
  - A page found by both the index and Hacker News appears once.
  - The line reads "Index: 12% built" (visited of listed, rounded down) until 95% have been visited, then disappears. It is absent when there is no index.
  - `fullText` never appears in the page.
- [ ] **Step 2: Implement** the service and page.
- [ ] **Step 3: Settings**, under "Casement search":
  - "Own index", a speed choice (500, 2,000 or 5,000 sites a day) and a Pause button.
  - A status line, such as "5,120 of 47,517 sites visited. 61,000 posts, 84 MB."
  - The reason when it is not running, in plain words, for each `IndexPause`. For example: "Paused on battery.", "Off while Windows uses a proxy.", "Stopped: the drive has under 2 GB free."
  - "Delete index", which asks first and says that it also pauses indexing.
  - The hint: "Visits public feeds from the Small Web list. Your searches of the index stay on this computer."
- [ ] **Step 4:** Credit "Site list: Kagi Small Web (MIT)." in About.
- [ ] **Step 5: Check in the real app** with a temporary profile, and view screenshots: the results page with and without an index, every Settings control, and each pause reason that can be brought about.
- [ ] **Step 6:** Run `npm test && npm run typecheck && npm run build`. Expected: PASS. Commit as "Show index results and controls".

---

### Task 7: Finish the stage

**Files:** Modify `README.md`.

- [ ] **Step 1:** Describe the index in the README: what it holds, its limits, what the visited sites and GitHub see, how to pause and delete it.
- [ ] **Step 2:** Package to a temporary folder and remove `resources/app-update.yml`, as in stage 2, first checking that the drive has room. In a temporary profile, the index fills and answers, and `sax` is in the in-app licences.
- [ ] **Step 3: Measure at full size** with 530,000 posts made from a sample of at least 2,000 real feeds, in a temporary folder that is deleted afterwards. Expected: ordinary searches under 200 ms, the file under 1 GB. Report searches made only of common words separately.
- [ ] **Step 4: Measure browsing** with the index running at 5,000 a day: the main process never blocks for over 50 ms because of the index, and a scrolling page loses no more frames than with it paused.
- [ ] **Step 5: Try the 30 searches of 2026-12-28 and 29** on an index of at least 5,000 feeds, and compare with stage 2. At the fastest speed this takes one day's allowance, about 5 hours. Tune only `TUNING`.
- [ ] **Step 6:** Run `npm test && npm run typecheck && npm run build`. Expected: PASS. Commit as "Describe the index in the README", with any tuning in a commit of its own.

The stage is done when the owner has seen that comparison. The index then fills over about 24 days of use at the default speed. Merging, pushing and releasing are separate decisions for the owner.
