# Human-first search for Casement: design

Status: approved 2026-12-26. Nothing here is built yet.

"Decided" marks what the owner chose. "Proposed" marks a call made while
writing this, open to correction.

## What this is for

Casement gets its own search engine, which finds more human-made content than
AI-made content. The assumed reason is that ordinary results are filling up
with AI-written pages.

**Goals**

- Type a search in any panel and get a Casement results page.
- Most results come from sources known to be human.
- Every result says why it is there.
- The app's own index is searched on the user's computer.

**Not goals**

- Matching Google on news, shopping, maps or local results.
- Judging whether an individual page was written by AI.
- Image or video search, accounts, or a hosted server.

**It has failed if**

- It claims a result is "guaranteed human".
- It slows down browsing or quietly fills the disk.
- Results are human but useless, so people switch back to Google.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| A | Own ranking over other sources | Quick, but depends entirely on them |
| B | Own index only | Independent and private, but narrow, and empty on day one |
| **C** | **Both** | **Most work; each covers the other's weakness** |

**Decided: C.**

## Order of work

Three stages. Each gets its own plan and is usable when finished.

### Stage 1: make the base safe

1. Move Electron from 33 to the current supported version, and update `ws`
   past the known flaw.
2. A malformed request, or a malformed guest message, must not cause an
   unhandled error in the main process.
3. Forget on exit also covers closed panels, `www.` addresses, and sites that
   stored data without setting a cookie.
4. Prefer HTTPS falls back to `http` when the connection is refused, and when
   the address was typed without a trailing slash. Private address ranges are
   matched correctly.
5. `localhost`, `localhost:3000` and bare private addresses open over `http`.
6. Scrolling goes the right way for guests, by wheel and by touch.
7. Workspace saves go to a temporary file that then replaces the old one. An
   unreadable workspace file is kept as a backup, never overwritten.

This stage adds the project's first automated tests (proposed: Vitest), one per
fix, each failing before the fix. The other review findings (pop-up sign-in,
audio in sleeping tabs, tracker blocking on a tracker's own site) are left out.

### Stage 2: results page, ranking and outside sources

Search works from this point, before the index exists.

### Stage 3: the app's own index

Results improve as it fills.

## What the user sees

```
+--------------------------------------------------------------+
|  [ sourdough starter not rising                 ]  [Search]  |
|  Index: 12% built                  Search Google instead >   |
|                                                              |
|  Why my starter stalled for a week                           |
|  someones-bread-blog.example                                 |
|  I nearly threw it out on day six, but...                    |
|  Personal site - published 2016          [Boost] [Block]     |
|                                                              |
|  Starter not rising after 10 days?                           |
|  cooking.stackexchange.com                                   |
|  Discussion - 14 answers                 [Boost] [Block]     |
|                                                              |
|  Hacker News did not respond. Showing everything else.       |
+--------------------------------------------------------------+
```

- The page opens inside the panel like any other page, so back, forward, tabs
  and sleeping tabs all work.
- "Search Google instead" repeats the search there.
- With no results, the page says so and offers Google.
- If a source fails or takes over 3 seconds, the rest are shown with a note.
- Settings gains: Casement as a search engine, a switch per outside source, the
  Stack Exchange sites to search, indexing speed and pause, disk used, "delete
  index", and the lists of boosted and blocked sites.
- Proposed: Casement is the default engine and new tab page on new installs.
  Anyone with saved settings keeps what they have and can switch in Settings.

## Where results come from

**Own index.** Seeded from Kagi's Small Web list (MIT licence), which holds
human-written sites. The list is refreshed weekly.

**Outside sources, each with its own switch, on by default**

- Hacker News, through its public search service.
- Stack Exchange. Its search covers one site per request, and use without a key
  has a daily allowance (300 requests per address, to be confirmed in the
  plan). Proposed: Stack Overflow, Super User and Cooking by default, the user
  can change them, and repeat searches are remembered in memory for the
  session. When the allowance runs out, the page says so.
- Marginalia is left out for now. Its public key was rate limited when tested,
  and real use needs a paid key.

**Blocklist.** The HUGE AI Blocklist (CC0, about 2,200 hosts). A copy ships
with the app and is refreshed weekly. It was last updated in October 2025, so
it will miss newer sites; the user's own block button covers the gap. A site
the user boosts is never hidden by this list.

## Ranking

Proposed starting values, kept together in one file so they are easy to tune:

1. Each source returns its best 20 matches in its own order.
2. The lists are merged by position, so one source's scores cannot swamp the
   others.
3. Scores are multiplied: own index 1.3, published before 30 November 2022
   (ChatGPT's release) 1.2, discussion with replies 1.1, boosted site 1.5.
4. Blocked sites are removed. No more than two results per site.
5. Duplicate addresses are merged.

Matching the search words comes first; the multipliers only adjust the order.

Labels state facts only: "Personal site", "Discussion", "Published 2016", "You
boosted this". Dates are the site's own claim. No label says "human-written".

## The index: size and limits

Measured on 200 feeds sampled evenly from the list on 2026-12-26:

| | |
|---|---|
| Feeds listed | 47,491 |
| Answered with posts | 177 of 200 (about 88%) |
| Posts per feed | about 30 |
| Size per feed, uncompressed | about 271 KB |
| Posts dated before ChatGPT's release (30 November 2022) | about 47% |
| Support "only send if changed" | about 98% |

Scaled up, taking everything would be about 11 GB of downloads and 1.3 million
posts per user. So, proposed:

- **20 posts per site at most:** the 10 newest and the 10 oldest in the feed.
  Old posts are kept on purpose, since they predate AI writing.
- **Title, link, date and the first 1,500 characters** of each post.
- **A 2 GB disk limit.** At the limit, indexing stops and Settings says so.
- **Three speeds:** 500, 2,000 (default) or 5,000 feeds a day. At the default,
  a full pass takes about 24 days and downloads up to about 0.5 GB a day before
  compression.
- **Feeds are visited in random order,** so early coverage is broad.
- Indexing starts only once Casement is the chosen search engine. It pauses on
  battery and can be paused by hand.
- Later visits ask only for changes. A feed that fails five times in a row is
  tried monthly.
- "Slow down" replies are obeyed. No site gets more than one request at a time.
- Feed files over 5 MB are skipped.

## How it is built

- **Separate process.** Fetching, reading feeds and searching the index run
  outside the main process, so browsing stays smooth. If it crashes, it
  restarts, and outside sources keep working.
- **Storage.** SQLite full-text search through Node's built-in module, in one
  file in the profile folder. This worked in Node 24 here, but has not been
  tried inside the new Electron. That check is the first step of stage 3; the
  fallback is the `better-sqlite3` package.
- **Results page.** Served at `casement://search?q=...`, built by the app with
  no scripts. It gets no access to the app's internal controls.
- **Main pieces,** each testable alone: feed reader, index, outside sources,
  ranking, results page. Ranking is a plain function with no Electron code.

### Safety

- Feed and source text is untrusted. It is reduced to plain text and escaped.
- Result links must be `http` or `https`.
- Ordinary web pages cannot open `casement://` addresses. Only the address bar
  and the results page itself can.
- Boost and Block are form submissions carrying a one-time code.
- The fetcher refuses private and local network addresses, including after a
  redirect, so a listed site cannot probe the user's home network.

### Privacy

- Index searches never leave the computer.
- Outside sources receive the search words and the user's network address, but
  no cookies or identifiers. Settings says this beside the switches.
- Searches are not logged and do not appear in Casement's history.
- Indexed sites see an ordinary feed request, unrelated to any search.

### Credit

- Results name and link their source. Stack Exchange text needs attribution
  under its licence.
- Post text stays on the user's computer. Only a short excerpt is displayed.
- The two lists are credited on the About screen.

## How we will know it works

- Automated tests cover feed parsing (including broken feeds), ranking,
  blocking, escaping, address checks and each source failing.
- Index searches return in under 200 ms with a full-size index.
- Browsing has no visible stutter while indexing.
- The owner tries 20 real searches of their own at the end of stage 2 and again
  in stage 3. Ranking values are tuned from that.

## Left to the builder

The feed-reading library, table layout, file names, page styling within
Casement's current look, and the exact retry timings.
