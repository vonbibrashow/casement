import { describe, expect, it } from 'vitest'
import { escapeHtml, mainWords, matchShare, toPlainText } from './text'

describe('toPlainText', () => {
  it('drops tags, decodes entities and collapses space', () => {
    expect(toPlainText('<p>Tom &amp; Jo&#39;s <b>loaf</b></p>\n<p>x</p>')).toBe("Tom & Jo's loaf x")
    expect(toPlainText('<p>one</p><p>two<br>three</p>')).toBe('one two three')
  })

  it('decodes once only, after the tags are gone', () => {
    expect(toPlainText('&lt;script&gt;')).toBe('<script>')
    expect(toPlainText('&amp;lt;')).toBe('&lt;')
  })

  it('decodes numeric and named entities', () => {
    expect(toPlainText('&#65;&#x42;&#X43; &quot;&apos;&nbsp;&hellip;&ndash;&mdash;')).toBe('ABC "\' …–—')
    expect(toPlainText('&lsquo;&rsquo;&ldquo;&rdquo;')).toBe('‘’“”')
  })

  it('survives entities that name no character', () => {
    expect(toPlainText('&#x110000;&#99999999999;&#0;&#xD800;')).toBe('����')
    expect(toPlainText('&bogus; &constructor; &')).toBe('&bogus; &constructor; &')
  })

  it('keeps a bare less-than sign', () => {
    expect(toPlainText('1 < 2 > 0')).toBe('1 < 2 > 0')
  })
})

describe('escapeHtml', () => {
  it('escapes markup and quotes', () => {
    expect(escapeHtml(`<a href="x">'&`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;')
  })
})

describe('mainWords', () => {
  it('leaves out common words', () => {
    expect(mainWords('Best way to clean cast iron')).toEqual(['clean', 'cast', 'iron'])
  })

  it('keeps them when there is nothing else', () => {
    expect(mainWords('to be or not to be')).toEqual(['to', 'be', 'or', 'not'])
  })

  it('strips a plural s from longer words and drops repeats', () => {
    expect(mainWords('leaks leak gas C++ c#')).toEqual(['leak', 'gas', 'c++', 'c#'])
  })

  it('drops a final apostrophe s, straight or curly', () => {
    expect(mainWords("what's wrong with my starter")).toEqual(['wrong', 'starter'])
    expect(mainWords('what’s wrong with Jo’S starter')).toEqual(['wrong', 'jo', 'starter'])
  })

  it('joins a word across any other apostrophe', () => {
    expect(mainWords("don't o’brien 'sourdough'")).toEqual(['dont', 'obrien', 'sourdough'])
  })

  it('cuts text written without spaces into pairs', () => {
    expect(mainWords('酵母作り方')).toEqual(['酵母', '母作', '作り', 'り方'])
    expect(mainWords('python入門 猫')).toEqual(['python', '入門', '猫'])
  })
})

describe('matchShare', () => {
  it('gives the share of the words that the text has', () => {
    expect(matchShare(['memory', 'leak'], 'Fixing leaks in C')).toBe(0.5)
  })

  it('matches word beginnings only', () => {
    expect(matchShare(['art'], 'How to start')).toBe(0)
  })

  it('reads apostrophes in the text the same way', () => {
    expect(matchShare(mainWords('dont feed the starter'), "Don't feed a starter’s jar")).toBe(1)
    expect(matchShare(mainWords("o'brien"), 'O’Brien on bread')).toBe(1)
    expect(matchShare(['s'], "It's Jo’s loaf")).toBe(0)
  })

  it('wants a one-letter word to be the whole word', () => {
    expect(matchShare(['c'], 'Cats and dogs')).toBe(0)
    expect(matchShare(['c'], 'Pointers in C.')).toBe(1)
  })

  it('finds pairs anywhere in text written without spaces', () => {
    expect(matchShare(mainWords('酵母作り方'), '天然酵母の作り方')).toBe(0.75)
    expect(matchShare(mainWords('猫'), '黒猫の話')).toBe(1)
  })

  it('cuts the text where it cuts the search, beside Chinese, Japanese and Thai', () => {
    expect(matchShare(mainWords('python'), '学习python教程')).toBe(1)
    expect(matchShare(mainWords('python 教程'), '学习python教程')).toBe(1)
    expect(matchShare(mainWords('c'), 'C言語')).toBe(1)
  })

  it('rules nothing out when there are no words to look for', () => {
    expect(matchShare(mainWords('!!!'), 'anything')).toBe(1)
  })
})
