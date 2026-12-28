import { describe, expect, it } from 'vitest'
import { matchOf, rank } from './rank'
import type { SitePrefs, SourceResult } from './types'

const QUERY = 'sourdough starter'
const NONE: SitePrefs = { boosted: [], blocked: [] }
const NO_AI = new Set<string>()

function result(url: string, more: Partial<SourceResult> = {}): SourceResult {
  return {
    url,
    title: 'Sourdough starter',
    snippet: '',
    kind: 'link',
    date: null,
    facts: [],
    credit: { text: 'Source', url: 'https://source.example/' },
    siteLimit: 2,
    ...more
  }
}

/** A list of results, each on its own site, named after the list and the rank. */
const list = (name: string, length: number): SourceResult[] =>
  Array.from({ length }, (_, i) => result(`https://${name}${i + 1}.example/`))

const urls = (lists: SourceResult[][], prefs = NONE, ai = NO_AI): string[] =>
  rank(QUERY, lists, prefs, ai).map((r) => r.url)

const sites = (lists: SourceResult[][], prefs = NONE, ai = NO_AI): string[] =>
  rank(QUERY, lists, prefs, ai).map((r) => r.site)

describe('matchOf', () => {
  const words = ['sourdough', 'starter']

  it('counts the title for half, and the title and snippet together for the other half', () => {
    expect(matchOf(words, { title: 'Sourdough starter', snippet: '' })).toBe(1)
    expect(matchOf(words, { title: 'Sourdough', snippet: 'My starter' })).toBe(0.75)
    expect(matchOf(words, { title: 'Bread', snippet: 'My sourdough starter' })).toBe(0.5)
  })

  it('reads the full text instead of the snippet when there is one', () => {
    const post = { title: 'Sourdough', snippet: 'My starter' }
    expect(matchOf(words, { ...post, fullText: 'No match' })).toBe(0.5)
    expect(matchOf(words, { ...post, snippet: 'No match', fullText: 'My starter' })).toBe(0.75)
  })
})

describe('rank', () => {
  it('puts the first of each list before the second of any', () => {
    expect(sites([list('a', 2), list('b', 2)])).toEqual(['a1.example', 'b1.example', 'a2.example', 'b2.example'])
  })

  it('takes only the first 20 of each list', () => {
    expect(urls([list('a', 25)])).toHaveLength(20)
  })

  it('lifts a boosted result from rank 4 above rank 1, but not from rank 8', () => {
    expect(sites([list('a', 4)], { ...NONE, boosted: ['a4.example'] })[0]).toBe('a4.example')
    const far = rank(QUERY, [list('a', 8)], { ...NONE, boosted: ['a8.example'] }, NO_AI)
    expect(far[0].site).toBe('a1.example')
    expect(far.find((r) => r.site === 'a8.example')?.boosted).toBe(true)
    expect(far[0].boosted).toBe(false)
  })

  it('drops a half match even when it has every multiplier', () => {
    const half = result('https://half.example/', {
      title: 'Sourdough bread',
      kind: 'discussion',
      date: Date.UTC(2015, 0, 1)
    })
    const full = result('https://full.example/')
    expect(sites([[full, half]], { ...NONE, boosted: ['half.example'] })).toEqual(['full.example'])
  })

  it('favours a result from before 30 November 2022', () => {
    const second = (date: number | null): string =>
      sites([[result('https://first.example/')], [result('https://dated.example/', { date })]])[0]
    expect(second(Date.UTC(2022, 10, 29))).toBe('dated.example')
    expect(second(Date.UTC(2022, 10, 30))).toBe('first.example')
    expect(second(null)).toBe('first.example')
  })

  it('favours a discussion', () => {
    const talk = result('https://talk.example/', { kind: 'discussion' })
    expect(sites([[result('https://first.example/')], [talk]])[0]).toBe('talk.example')
  })

  it('counts words in the snippet, but words in the title for more', () => {
    const inSnippet = result('https://snippet.example/', { title: 'Sourdough', snippet: 'My starter' })
    const inTitle = result('https://title.example/')
    expect(sites([[inSnippet, inTitle]])).toEqual(['title.example', 'snippet.example'])
  })

  it('judges a result by its full text', () => {
    const post = { title: 'Sourdough', snippet: 'Day one' }
    const found = result('https://found.example/', { ...post, fullText: 'Day one of my starter' })
    expect(sites([[result('https://not.example/', post), found]])).toEqual(['found.example'])
  })

  it('keeps a result with every word in its full text only, for half the score', () => {
    const post = { title: 'Bread', snippet: 'Day one', fullText: 'My sourdough starter' }
    const inText = result('https://text.example/', post)
    const partly = result('https://partly.example/', { title: 'Sourdough', snippet: 'My starter' })
    expect(sites([[inText], [partly]])).toEqual(['partly.example', 'text.example'])
    expect(urls([[{ ...inText, fullText: 'My starter' }]])).toEqual([])
  })

  it('lifts a personal site from rank 4 above rank 1, but not from rank 5', () => {
    const personalAt = (place: number): string => {
      const results = list('a', place)
      results[place - 1].kind = 'personal'
      return sites([results])[0]
    }
    expect(personalAt(4)).toBe('a4.example')
    expect(personalAt(5)).toBe('a1.example')
  })

  it('drops a result with every word in the snippet but none in the title', () => {
    const passing = result('https://a.example/', { title: 'Bread', snippet: 'My sourdough starter' })
    expect(urls([[passing]])).toEqual([])
  })

  it('keeps a result with three of five main words, but not with two', () => {
    const three = result('https://three.example/', { title: 'Sourdough starter rising' })
    const two = result('https://two.example/', { title: 'Sourdough starter' })
    const found = rank('sourdough starter rising cold kitchen', [[two, three]], NONE, NO_AI)
    expect(found.map((r) => r.site)).toEqual(['three.example'])
  })

  it('removes AI-listed sites unless boosted', () => {
    const lists = [[result('https://blog.ai.example/')]]
    const ai = new Set(['ai.example'])
    expect(urls(lists, NONE, ai)).toEqual([])
    expect(urls(lists, { ...NONE, boosted: ['ai.example'] }, ai)).toHaveLength(1)
  })

  it('always removes a blocked site', () => {
    const prefs = { boosted: ['a.example'], blocked: ['a.example'] }
    expect(urls([[result('https://a.example/')]], prefs)).toEqual([])
  })

  it('limits results per site, ignoring www', () => {
    const pages = (siteLimit: 2 | 5): SourceResult[] =>
      Array.from({ length: 8 }, (_, i) =>
        result(`https://${i % 2 ? 'www.' : ''}a.example/${i}`, { siteLimit })
      )
    expect(urls([pages(2)])).toHaveLength(2)
    expect(urls([pages(5)])).toHaveLength(5)
  })

  it('shows one address once, with both scores added', () => {
    const variants = [
      'http://www.same.example/page/#part',
      'https://same.example/page?utm_source=x&utm_medium=y'
    ]
    // Alone at rank 2 it would lose to either first place; its two scores together win.
    const lists = variants.map((url, i) => [result(`https://first${i}.example/`), result(url)])
    expect(sites(lists)).toEqual(['same.example', 'first0.example', 'first1.example'])
  })

  it('keeps the copy with the higher score', () => {
    const lower = result('https://same.example/a', { title: 'Sourdough' })
    const higher = result('http://same.example/a', { kind: 'discussion' })
    expect(urls([[lower], [higher]])).toEqual(['http://same.example/a'])
  })

  it('tells pages apart by their other query parameters', () => {
    const lists = [[result('https://a.example/item?id=1'), result('https://a.example/item?id=2')]]
    expect(urls(lists)).toHaveLength(2)
  })

  it('reads a host with a final dot as the same site', () => {
    const dotted = [[result('https://www.a.com./x')]]
    expect(sites(dotted)).toEqual(['a.com'])
    expect(urls(dotted, { ...NONE, blocked: ['a.com'] })).toEqual([])
    expect(urls(dotted, NONE, new Set(['a.com']))).toEqual([])
    const pages = ['a.com/1', 'a.com./2', 'a.com/3'].map((path) => result(`https://${path}`))
    expect(urls([pages])).toHaveLength(2)
    expect(urls([[result('https://a.com/x')], [result('https://a.com./x')]])).toHaveLength(1)
    expect(urls([[result('https://a.com:8080/x')], [result('https://a.com.:8080/x')]])).toHaveLength(1)
  })

  it('drops links that are not web addresses', () => {
    const lists = [[result('javascript:alert(1)'), result('file:///c:/secret'), result('not a url')]]
    expect(urls(lists)).toEqual([])
  })
})
