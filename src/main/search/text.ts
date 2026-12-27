const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”'
}

function decodeEntity(entity: string, name: string): string {
  if (name[0] !== '#') return Object.hasOwn(NAMED, name) ? NAMED[name] : entity
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1))
  // Source text is untrusted: fromCodePoint throws past the last code point.
  const valid = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
  return valid ? String.fromCodePoint(code) : '\ufffd'
}

export function toPlainText(html: string): string {
  return (
    html
      // Inline tags can sit inside a word; every other tag separates words.
      .replace(/<\/?(?:a|b|i|u|s|em|strong|code|span|sub|sup)\b[^>]*>/gi, '')
      // A tag starts with a letter, so "1 < 2" is left alone.
      .replace(/<[a-z!/][^>]*>/gi, ' ')
      // After the tags, and in one pass, so escaped markup stays visible as text.
      .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, decodeEntity)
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

// Chinese, Japanese and Thai are written without spaces between words.
const SPACELESS_LETTER = '[\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Thai}]'
const SPACELESS = new RegExp(SPACELESS_LETTER, 'u')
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
  const words = tokens(query).flatMap((word) => (SPACELESS.test(word) ? pairs(word) : [word]))
  const telling = words.filter((word) => !COMMON.has(word))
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
