import { describe, expect, it } from 'vitest'
import { parseSiteList } from './siteList'

describe('parseSiteList', () => {
  it('reads one address a line, whatever the line endings', () => {
    expect(parseSiteList('\uFEFFhttps://a.example/feed\r\nhttp://b.example/rss.xml\n')).toEqual([
      'https://a.example/feed',
      'http://b.example/rss.xml'
    ])
  })

  it.each([
    ['a space', 'https://a.example/feed https://b.example/feed'],
    ['a comma', 'https://a.example/feed, https://b.example/feed'],
    ['nothing', 'https://a.example/feedhttps://b.example/feed']
  ])('reads two addresses on one line with %s between them', (_, line) => {
    expect(parseSiteList(line)).toEqual(['https://a.example/feed', 'https://b.example/feed'])
  })

  it('leaves an address inside another alone', () => {
    const urls = ['https://a.example/?url=https://b.example/feed', 'https://a.example/web/https://b.example/']
    expect(parseSiteList(urls.join('\n'))).toEqual(urls)
  })

  it('leaves out blank lines, comments and anything but web addresses', () => {
    const lines = [
      '',
      '  ',
      '# https://comment.example/feed',
      'https://a.example/feed # https://old.example/feed',
      'ftp://b.example/feed',
      'javascript:alert(1)',
      'c.example/feed',
      'https://'
    ]
    expect(parseSiteList(lines.join('\n'))).toEqual(['https://a.example/feed'])
  })

  it('counts an address once however it is written, and gives the form that is fetched', () => {
    const lines = [
      'https://A.example:443/Feed',
      'https://a.example/Feed',
      'https://a.example/Feed#top',
      'https://a.example/feed'
    ]
    expect(parseSiteList(lines.join('\n'))).toEqual(['https://a.example/Feed', 'https://a.example/feed'])
  })

  it.each(['\uFEFF\r\n <!doctype html>', '<pre>'])('finds nothing in a page: %j', (start) => {
    expect(parseSiteList(`${start}\nhttps://a.example/feed\n`)).toEqual([])
  })

  it.each([',', ';', ', ', ',,,, ', ' ', '#', ' #', 'https://a,'])('reads 5 MB of %j quickly', (part) => {
    const text = part.repeat((5 * 1024 * 1024) / part.length)
    const start = performance.now()
    parseSiteList(text)
    expect(performance.now() - start).toBeLessThan(5000)
  })
})
