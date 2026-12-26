import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listPanelPartitions, noteVisitedOrigin, originsToForget, visitedOrigins } from './origins'
import { DEFAULT_RULES } from './rules'

const rules = {
  ...DEFAULT_RULES,
  enabled: true,
  clearAdult: false,
  forgetDomains: ['forget.test'],
  keepDomains: ['keep.forget.test']
}

describe('originsToForget', () => {
  it('covers both schemes and www without having seen the site', () =>
    expect(originsToForget([], [], rules)).toEqual(
      expect.arrayContaining([
        'https://forget.test',
        'https://www.forget.test',
        'http://forget.test',
        'http://www.forget.test'
      ])
    ))

  it('covers subdomains and ports that were visited', () =>
    expect(originsToForget(['https://m.forget.test:8443/a'], [], rules)).toContain('https://m.forget.test:8443'))

  it('covers every variant of a visited www address', () =>
    expect(originsToForget(['https://www.m.forget.test:8443/a'], [], rules)).toEqual(
      expect.arrayContaining([
        'https://www.m.forget.test:8443',
        'https://m.forget.test',
        'https://www.m.forget.test',
        'http://m.forget.test',
        'http://www.m.forget.test'
      ])
    ))

  it('covers hosts known only from cookies', () =>
    expect(originsToForget([], ['shop.forget.test'], rules)).toContain('https://shop.forget.test'))

  it('never includes kept or unrelated sites', () => {
    const out = originsToForget(
      ['https://keep.forget.test/', 'https://www.keep.forget.test:8443/', 'https://other.test/'],
      ['keep.forget.test', 'other.test'],
      rules
    )
    expect(out.filter((o) => /keep|other/.test(o))).toEqual([])
  })

  it('has no duplicates', () => {
    const out = originsToForget(['https://forget.test/a', 'https://www.forget.test/b'], ['forget.test'], rules)
    expect(out).toHaveLength(new Set(out).size)
    expect(out).toHaveLength(4)
  })

  // An origin Chromium cannot read would clear the whole session, kept sites included.
  it('only ever returns well-formed web origins', () => {
    const out = originsToForget(
      ['about:blank', 'not a url', 'file:///forget.test'],
      ['', '127.0.0.1'],
      { ...rules, forgetDomains: ['127.0.0.1', 'forget.test/path', 'bad domain', ''] }
    )
    expect(out.sort()).toEqual(['http://127.0.0.1', 'https://127.0.0.1'])
  })
})

describe('visited origins', () => {
  it('remembers web origins once, and nothing else', () => {
    noteVisitedOrigin('https://a.test:8443/one?q=1')
    noteVisitedOrigin('https://a.test:8443/two')
    noteVisitedOrigin('about:blank')
    noteVisitedOrigin('nonsense')
    expect(visitedOrigins()).toEqual(['https://a.test:8443'])
  })
})

describe('listPanelPartitions', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'casement-origins-'))
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('finds sessions of closed panels', async () => {
    for (const name of ['panel-a', 'panel-b', 'misc']) await mkdir(join(dir, 'Partitions', name), { recursive: true })
    await writeFile(join(dir, 'Partitions', 'panel-file'), '')
    expect((await listPanelPartitions(dir)).sort()).toEqual(['persist:panel-a', 'persist:panel-b'])
  })

  it('returns none when no session folder exists', async () => expect(await listPanelPartitions(dir)).toEqual([]))
})
