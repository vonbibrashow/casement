import { fanlightLogo } from '@shared/fanlightLogo'
import { escapeHtml } from './text'
import type { RankedResult } from './types'

export interface PageModel {
  query: string
  results: RankedResult[]
  /** How many of the sources answered, which decides what a page without results may claim. */
  answers: 'all' | 'some' | 'none' | 'not asked'
  notes: string[]
  /** The one-time code the page's Boost, Block and Undo buttons send back. Null leaves them out. */
  code: string | null
  notice: { text: string; undoSite: string } | null
  /** How much of the app's own index is built, while that is worth saying. */
  indexLine: string | null
}

export const PAGE_HEADERS: Record<string, string> = {
  'content-type': 'text/html; charset=utf-8',
  // A code works once, so a stored copy of the page would only hold dead buttons.
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; form-action casement:; frame-ancestors 'none'; base-uri 'none'"
}

// The colours are those of tailwind.config.js, which a page with no build step cannot use.
const STYLE = `
:root { color-scheme: dark; }
body { margin: 0; padding: 16px; background: #141519; color: #e2e8f0;
  font: 15px/1.5 Inter, 'Segoe UI', system-ui, sans-serif; overflow-wrap: anywhere; }
main { max-width: 720px; margin: 0 auto; }
a { color: #6d8cff; }
p { margin: 2px 0; }
input, button { font: inherit; color: inherit; background: #1b1d23;
  border: 1px solid #2e323d; border-radius: 6px; padding: 6px 12px; }
button { cursor: pointer; }
a:focus-visible, input:focus-visible, button:focus-visible { outline: 2px solid #6d8cff; outline-offset: 2px; }
.search { display: flex; align-items: center; gap: 8px; }
.search a, .get svg { flex: none; }
.search a, h1 svg { display: block; }
.search input { flex: 1; min-width: 0; }
article, .notice { background: #1b1d23; border: 1px solid #2e323d; border-radius: 8px;
  padding: 8px 12px; margin: 8px 0; }
h2 { font-size: 17px; margin: 0; }
/* A colour, not opacity, which would fade the links too: 6.6:1 on a card. */
.quiet { font-size: 13px; color: #9aa3b2; }
.foot { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin-top: 2px; }
.foot p { flex: 1 1 12em; min-width: 0; margin: 0; }
.actions { display: flex; gap: 6px; margin-left: auto; }
.actions button { font-size: 13px; min-height: 28px; padding: 2px 10px; }
.notice { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.home { display: flex; flex-direction: column; min-height: calc(100vh - 32px); }
.home .middle { flex: 1; display: flex; flex-direction: column; justify-content: center;
  gap: 16px; width: 100%; max-width: 560px; margin: 0 auto; }
.home h1 { display: flex; flex-direction: column; align-items: center; gap: 12px;
  font-size: 36px; font-weight: 600; line-height: 1; margin: 0; }
.home .quiet { text-align: center; }
.home .search input { padding: 10px 14px; }
.home .search button { padding: 10px 16px; }
.get { display: flex; justify-content: center; align-items: center; gap: 8px;
  border-top: 1px solid #2e323d; margin-top: 16px; padding-top: 12px; }
`

function button(action: string, label: string, name: string): string {
  return `<button name="action" value="${action}" aria-label="${escapeHtml(name)}">${label}</button>`
}

function rateForm(code: string, site: string, className: string, content: string): string {
  return `<form method="post" action="casement://search/rate" class="${className}">
<input type="hidden" name="code" value="${escapeHtml(code)}">
<input type="hidden" name="site" value="${escapeHtml(site)}">
${content}
</form>`
}

function card(result: RankedResult, code: string | null): string {
  const { site, boosted, credit } = result
  const details = [...result.facts, ...(boosted ? ['You boosted this'] : [])].map(escapeHtml)
  details.push(`<a href="${escapeHtml(credit.url)}">${escapeHtml(credit.text)}</a>`)
  const boost = boosted
    ? button('clear', 'Remove boost', `Remove boost for ${site}`)
    : button('boost', 'Boost', `Boost ${site}`)
  const actions =
    code === null
      ? ''
      : rateForm(code, site, 'actions', `${boost}\n${button('block', 'Block', `Block ${site}`)}`)
  return `<article>
<h2><a href="${escapeHtml(result.url)}">${escapeHtml(result.title)}</a></h2>
<p class="quiet">${escapeHtml(site)}</p>
${result.snippet ? `<p>${escapeHtml(result.snippet)}</p>` : ''}
<div class="foot">
<p class="quiet">${details.join(' · ')}</p>
${actions}
</div>
</article>`
}

/** What can truthfully be said when there is nothing to show. */
function emptyText(query: string, answers: PageModel['answers']): string {
  if (answers === 'not asked') {
    return 'No sources are switched on. Turn one on in Settings, under Fanlight search.'
  }
  return `No results for "${escapeHtml(query)}"${answers === 'some' ? ' from the sources that answered' : ''}.`
}

function body({ query, results, answers, notes, code, notice, indexLine }: PageModel): string {
  const undo =
    notice &&
    code !== null &&
    rateForm(
      code,
      notice.undoSite,
      'notice',
      `<span>${escapeHtml(notice.text)}</span>\n${button('clear', 'Undo', `Undo blocking ${notice.undoSite}`)}`
    )
  const noted = notes.map((note) => `<p>${escapeHtml(note)}</p>`)
  const built = indexLine && `<p class="quiet">${escapeHtml(indexLine)}</p>`
  if (!query) return [undo, ...noted].join('\n')

  // URLSearchParams, because encodeURIComponent throws on half of an emoji.
  const google = `https://www.google.com/search?${new URLSearchParams({ q: query })}`
  const elsewhere = `<p><a href="${escapeHtml(google)}">Search Google instead</a></p>`
  if (results.length) {
    return [undo, elsewhere, ...results.map((result) => card(result, code)), ...noted, built].join('\n')
  }
  // Whether there are results is then unknown, so the notes speak for themselves.
  if (answers === 'none') return [undo, ...noted, elsewhere, built].join('\n')
  const empty = `<p>${emptyText(query, answers)}</p>`
  return [undo, empty, elsewhere, ...noted, built].join('\n')
}

const GET_CASEMENT = 'https://github.com/vonbibrashow/casement/releases/latest'

// Casement's icon in small: scripts/make-icon.mjs draws the large one.
const CASEMENT_ICON = `<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
<rect width="20" height="20" rx="4.5" fill="#272b36"/>
<rect x="3.5" y="3.5" width="6" height="6" rx="1" fill="#6d8cff"/>
<rect x="10.5" y="3.5" width="6" height="6" rx="1" fill="#424a5e"/>
<rect x="3.5" y="10.5" width="6" height="6" rx="1" fill="#424a5e"/>
<rect x="10.5" y="10.5" width="6" height="6" rx="1" fill="#ffc86b"/>
</svg>`

function searchForm(query: string): string {
  // The homepage shows a large logo above the form instead.
  const home = query && `<a href="casement://search/" aria-label="Fanlight home">${fanlightLogo(40)}</a>\n`
  return `<form method="get" action="casement://search/" class="search" role="search">
${home}<input type="search" name="q" value="${escapeHtml(query)}" aria-label="Search the web"${query ? '' : ' autofocus'}>
<button>Search</button>
</form>`
}

function homepage(model: PageModel): string {
  return `<main class="home">
<div class="middle">
<h1>${fanlightLogo(136)}Fanlight</h1>
<p class="quiet">Search the web people wrote</p>
${searchForm('')}
${body(model)}
</div>
<p class="get">${CASEMENT_ICON}<a href="${GET_CASEMENT}">Get the Casement browser</a></p>
</main>`
}

export function renderPage(model: PageModel): string {
  const { query } = model
  const title = query ? `${escapeHtml(query)} - Fanlight` : 'Fanlight'
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
${query ? `<main>\n${searchForm(query)}\n${body(model)}\n</main>` : homepage(model)}
</body>
</html>
`
}
