import sax from 'sax'

// Exported by sax, though its types only mention the copy each parser holds.
const { ENTITIES } = sax as unknown as { ENTITIES: Record<string, string> }

function decodeEntity(entity: string, name: string): string {
  // The HTML entities by their exact names: &Eacute; and &eacute; are different letters.
  if (name[0] !== '#') return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : entity
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1))
  // Source text is untrusted: fromCodePoint throws past the last code point.
  const valid = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
  return valid ? String.fromCodePoint(code) : '\ufffd'
}

// No tag pattern here reaches past a "<": over many unclosed tags that would take hours.
const CODE_TAG = /<(\/?)(script|style)(?=[\s/>])[^<>]*>/gi

/** Cuts out scripts and styles. One that is never closed is left as an ordinary tag. */
function dropCode(html: string): string {
  const tags = [...html.matchAll(CODE_TAG)]
  // Noted first, so that each opening need not search the rest of the text for its end.
  const lastClose: Record<string, number> = {}
  for (const tag of tags) if (tag[1]) lastClose[tag[2].toLowerCase()] = tag.index
  let kept = ''
  let from = 0
  let inside = ''
  for (const tag of tags) {
    const name = tag[2].toLowerCase()
    if (!inside && !tag[1] && lastClose[name] > tag.index) {
      inside = name
      kept += `${html.slice(from, tag.index)} `
    } else if (inside === name && tag[1]) {
      inside = ''
      from = tag.index + tag[0].length
    }
  }
  return kept + html.slice(from)
}

export function toPlainText(html: string): string {
  return (
    dropCode(html)
      // Inline tags can sit inside a word; every other tag separates words.
      .replace(/<\/?(?:a|b|i|u|s|em|strong|code|span|sub|sup)\b[^<>]*>/gi, '')
      // A tag starts with a letter, so "1 < 2" is left alone.
      .replace(/<[a-z!/][^<>]*>/gi, ' ')
      // After the tags, and in one pass, so escaped markup stays visible as text.
      .replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, decodeEntity)
      .replace(/\s+/g, ' ')
      .trim()
  )
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c])
}

const COMMON = new Set(
  ('a an and are as at be best by can do does for from get how i in is it my not of on or that the ' +
    'this to vs was way what when where which who why will with you your').split(' ')
)

const wordSet = (words: string): Set<string> => new Set(words.split(' '))

const ASKING = wordSet('how what when where which who why')
const HELPERS = wordSet('can could do does did is are am should will would has have')
const SUBJECTS = wordSet('a an the i you we they he she it this that these those there my your our')
const AFTER_ASKING = new Set([...HELPERS, ...SUBJECTS, ...wordSet('to long much many often far not')])
// These rarely start anything but a question, whatever follows: "is remote work lonely".
const LONG_QUESTION = wordSet('is are does did should could would')

// "best" and "not" are common, but a question without them asks for something else.
const FILLER = new Set([
  ...COMMON,
  ...wordSet('am did has have should would could if so me we im ive keep keeps people')
])
FILLER.delete('best')
FILLER.delete('not')

const NEVER_TOPIC = wordSet('a an the i it me my we you your')
const NAMED_IN_CODE = new RegExp(
  '^(?:(?:for|do) loop|(?:if|for|do|when) statement|(?:where|from|with|when|on) clause|' +
    'get (?:method|request)|(?:this|is|as|in|if|for|do|from|with) (?:keyword|operator))s?$'
)

/** The word without its punctuation, and "can't" as "not": what is asked matters, not the form. */
function bareWord(word: string): string {
  const plain = word.toLowerCase().replace(/[?!.,:;]+$/, '')
  if (/n['’]t$/.test(plain)) return 'not'
  return plain.replace(/['’]s$/, '').replace(/['’]/g, '')
}

function isQuestion(bare: string[], words: string[]): boolean {
  const [first, second = ''] = bare
  if (ASKING.has(first)) return AFTER_ASKING.has(second) || /['’]s$/.test(words[0])
  if (first === 'best') return /^ways?$/.test(second) && bare[2] === 'to'
  if (HELPERS.has(first) && SUBJECTS.has(second)) return true
  return LONG_QUESTION.has(first) && bare.length >= 5
}

/** The words of a question without its filler, or null for any other search. */
function askedWords(query: string): { word: string; topic: boolean }[] | null {
  if (/["“”]/.test(query)) return null
  const words = query.trim().split(/\s+/)
  const bare = words.map(bareWord)
  if (!isQuestion(bare, words)) return null

  const kept = words.flatMap((word, i) => {
    const [before = '', here, after = ''] = [bare[i - 1], bare[i], bare[i + 1]]
    if (!/[\p{L}\p{N}]/u.test(here)) return []
    if (/^ways?$/.test(here) || (here === 'best' && /^ways?$/.test(after))) return []
    // "to make bread" and "making people lonely", but not "gnu make".
    if (/^mak(?:e|es|ing)$/.test(here) && (/^(?:to|i|you|we)$/.test(before) || /^(?:people|me|you)$/.test(after))) return []
    if (!FILLER.has(here)) return [{ word: here === 'not' ? here : word.replace(/[?!.,:;]+$/, ''), topic: false }]
    // "for loop", "use this in javascript" but not "use for a sore throat", "between a and an".
    const used = /^us(?:e|ing)$/.test(before) && (!after || after === 'in') && !NEVER_TOPIC.has(here)
    const compared =
      (before === 'between' && after === 'and') || (before === 'and' && bare[i - 3] === 'between')
    const comparedOnly = compared && (after === 'and' || !after || FILLER.has(after))
    const topic = NAMED_IN_CODE.test(`${here} ${after}`) || used || comparedOnly
    return topic ? [{ word: here, topic }] : []
  })
  // One word alone says too little: "how to make bread" is more than "bread".
  return kept.length > 1 ? kept : null
}

/**
 * What the sources are asked. Stack Exchange wants every word to be on the page, so the filler of
 * a question would hide most answers. Other searches are left alone: in "bash if statement" or
 * "for loop python" the same words are the point.
 */
export const wordsToSend = (query: string): string =>
  askedWords(query)?.map(({ word }) => word).join(' ') ?? query.trim()

// Chinese, Japanese and Thai are written without spaces between words.
const SPACELESS_LETTER = '[\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Thai}]'
export const SPACELESS = new RegExp(SPACELESS_LETTER, 'u')
const SPACELESS_RUNS = new RegExp(`(${SPACELESS_LETTER}+)`, 'u')

// "what's" is read as "what" and "don't" as "dont", so no stray "s" or "t" is left to match.
const FINAL_S = /(?<=[\p{L}\p{M}\p{N}])['’]s(?![\p{L}\p{M}\p{N}])/gu
const INNER_APOSTROPHE = /(?<=[\p{L}\p{M}\p{N}])['’](?=[\p{L}\p{M}\p{N}])/gu

// Marks count as part of a letter: Thai and Hindi vowels would otherwise split words.
const split = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(FINAL_S, '')
    .replace(INNER_APOSTROPHE, '')
    .split(/[^\p{L}\p{M}\p{N}+#]+/u)
    .filter(Boolean)

// Searches and texts are both cut here too, or "python" would not be found in "学习python教程".
const tokens = (text: string): string[] =>
  split(text).flatMap((word) => word.split(SPACELESS_RUNS).filter(Boolean))

function pairs(run: string): string[] {
  const letters = Array.from(run)
  if (letters.length === 1) return letters
  return letters.slice(1).map((letter, i) => letters[i] + letter)
}

export function mainWords(query: string): string[] {
  const asked = askedWords(query)
  const topics = new Set(asked?.flatMap(({ word, topic }) => (topic ? [word] : [])))
  const words = tokens(wordsToSend(query)).flatMap((word) => (SPACELESS.test(word) ? pairs(word) : [word]))
  const telling = words.filter((word) => topics.has(word) || !COMMON.has(word))
  const stems = (telling.length ? telling : words).map((word) =>
    word.length > 3 ? word.replace(/s$/, '') : word
  )
  return [...new Set(stems)]
}

/** The share of the words found in the text, 0 to 1. */
export function matchShare(words: string[], text: string): number {
  // A search of only punctuation or symbols gives nothing to judge results by.
  if (!words.length) return 1
  const lower = text.toLowerCase()
  const textWords = tokens(text)
  const found = words.filter((word) => {
    if (SPACELESS.test(word)) return lower.includes(word)
    if (word.length === 1) return textWords.includes(word)
    return textWords.some((textWord) => textWord.startsWith(word))
  })
  return found.length / words.length
}
