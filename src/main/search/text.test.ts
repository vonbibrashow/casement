import { describe, expect, it } from 'vitest'
import { escapeHtml, mainWords, matchShare, toPlainText, wordsToSend } from './text'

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

  it('drops scripts and styles with their contents', () => {
    expect(toPlainText('one<script type="x">if (a < b) go()</script>two')).toBe('one two')
    expect(toPlainText('one<STYLE>p > a { color: red }</Style >two')).toBe('one two')
    expect(toPlainText('<script>a()</script>mid<script>b()</script>')).toBe('mid')
    expect(toPlainText('How <script> tags work')).toBe('How tags work')
    expect(toPlainText('<script>one<style>p{}</style>two')).toBe('one two')
    expect(toPlainText('<script>a("<style>")</script>kept</style>')).toBe('kept')
    expect(toPlainText('<script-loader>x</script-loader>')).toBe('x')
    expect(toPlainText('&lt;style&gt; is a tag')).toBe('<style> is a tag')
  })

  it('knows the HTML entities, minding their case', () => {
    expect(toPlainText('Caf&eacute; &Eacute;t&eacute; &frac12; &euro;')).toBe('Café Été ½ €')
    expect(toPlainText('&lol; &EACUTE; &toString;')).toBe('&lol; &EACUTE; &toString;')
  })

  it.each(['<a ', '<script ', '<script>', '<style>', '<!'])(
    'stays quick on %j repeated',
    (piece) => {
      const hostile = piece.repeat(Math.ceil(300_000 / piece.length))
      const start = performance.now()
      toPlainText(hostile)
      expect(performance.now() - start).toBeLessThan(3000)
    },
    60_000
  )

  it('keeps a bare less-than sign', () => {
    expect(toPlainText('1 < 2 > 0')).toBe('1 < 2 > 0')
  })
})

describe('escapeHtml', () => {
  it('escapes markup and quotes', () => {
    expect(escapeHtml(`<a href="x">'&`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;')
  })
})

describe('wordsToSend', () => {
  it.each([
    ['how to keep cast iron from rusting', 'cast iron rusting'],
    ['Why is my sourdough bread so dense?', 'sourdough bread dense'],
    ["what's a good RSS reader", 'good RSS reader'],
    ['best way to learn piano as an adult', 'learn piano adult'],
    ['What is the best way to learn piano?', 'learn piano'],
    ['is remote work making people lonely', 'remote work lonely'],
    ['how to make sourdough starter', 'sourdough starter'],
    ['how long to boil eggs', 'long boil eggs'],
    ['why can’t I log in', 'not log'],
    ['what can I use for a sore throat', 'use sore throat'],
    ['what can I use as a substitute for buttermilk', 'use substitute buttermilk'],
    ['what is the purpose of method overloading', 'purpose method overloading'],
    ['how to send data with request in python', 'send data request python'],
    ['what is the difference between a cat and a dog', 'difference between cat dog'],
    ["why doesn't my wifi work", 'not wifi work']
  ])('drops the filler words of a question: %s', (query, sent) => {
    expect(wordsToSend(query)).toBe(sent)
  })

  it.each([
    'bash if statement',
    'for loop python',
    'gnu make tutorial',
    'javascript this keyword',
    'substitute for buttermilk',
    'do while loop java',
    'where clause sql',
    'when statement kotlin',
    'can bus protocol',
    'will smith movies',
    'Who tour dates 2024',
    'best way inn hotel',
    'am besten brot backen',
    'do que é feito o pão',
    'best books on writing'
  ])('leaves a search that is not worded as a question alone: %s', (query) => {
    expect(wordsToSend(query)).toBe(query)
  })

  it.each([
    ['what is the difference between get and post', 'difference between get post'],
    ['what is the difference between a and an', 'difference between a an'],
    ['what is the difference between which and that', 'difference between which that'],
    ['how to send a get request in python', 'send get request python'],
    ['how to do a for loop in python', 'for loop python'],
    ['how to write an if statement in bash', 'write if statement bash'],
    ['how do I use this in javascript', 'use this javascript'],
    ['how to use where in sql', 'use where sql'],
    ['how to write a makefile with gnu make', 'write makefile gnu make'],
    ['why does make rebuild everything', 'make rebuild everything'],
    ['how do I use this old phone', 'use old phone']
  ])('keeps a common word that is the topic: %s', (query, sent) => {
    expect(wordsToSend(query)).toBe(sent)
  })

  it('keeps "not" and "best", which change what is asked', () => {
    expect(wordsToSend('why is my wifi not working')).toBe('wifi not working')
    expect(wordsToSend('what is the best keyboard for programming')).toBe('best keyboard programming')
  })

  it('leaves a question alone if fewer than two words would be left', () => {
    expect(wordsToSend('what is it')).toBe('what is it')
    expect(wordsToSend('how to make bread')).toBe('how to make bread')
    expect(wordsToSend('how to make bread ?')).toBe('how to make bread ?')
  })

  it('leaves a quoted phrase alone', () => {
    expect(wordsToSend('who is "the who"')).toBe('who is "the who"')
    expect(wordsToSend('what does “to be or not to be” mean')).toBe('what does “to be or not to be” mean')
  })
})

describe('mainWords', () => {
  it('judges a question by the words that are sent', () => {
    expect(mainWords('how to keep cast iron from rusting')).toEqual(['cast', 'iron', 'rusting'])
    expect(mainWords('why is my wifi not working')).toEqual(['wifi', 'working'])
    expect(mainWords("why can't I log in")).toEqual(['log'])
  })

  it('judges a question by a common word that is its topic', () => {
    expect(mainWords('what is the difference between get and post')).toEqual(['difference', 'between', 'get', 'post'])
    expect(mainWords('how to use where in sql')).toEqual(['use', 'where', 'sql'])
  })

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
