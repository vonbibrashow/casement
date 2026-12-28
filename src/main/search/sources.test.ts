import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Sources, type FetchLike, type SourceChoice } from './sources'

const HN: SourceChoice = { hackerNews: true, stackExchangeSites: [] }
const SE: SourceChoice = { hackerNews: false, stackExchangeSites: ['cooking'] }
const BOTH: SourceChoice = { hackerNews: true, stackExchangeSites: ['cooking'] }

const LIMIT = "Stack Exchange's daily limit is used up. Try again tomorrow."
const PAUSE = 'Stack Exchange asked for a short pause. Try again in a moment.'
const DAY = 24 * 60 * 60 * 1000

const hit = (over: object = {}) => ({
  objectID: '101',
  title: 'Why bread rises',
  url: 'https://example.com/bread',
  story_text: null,
  num_comments: 83,
  created_at_i: Date.UTC(2025, 5, 1) / 1000,
  ...over
})

const question = (over: object = {}) => ({
  title: 'Cleaning a cast iron pan',
  link: 'https://cooking.stackexchange.com/questions/1/cleaning',
  body: '<p>How do I clean it?</p>',
  answer_count: 2,
  creation_date: Date.UTC(2017, 2, 1) / 1000,
  content_license: 'CC BY-SA 3.0',
  owner: { display_name: 'Bonnie' },
  ...over
})

const reply = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })

const refusal = (error_name: string, error_message: string): Response =>
  reply({ error_id: 400, error_name, error_message }, 400)

type Handler = (url: URL, signal: AbortSignal) => Response | Promise<Response>

const usual: Handler = (url) =>
  url.hostname === 'hn.algolia.com' ? reply({ hits: [hit()] }) : reply({ items: [question()] })

/** Answers one source differently and the other as usual. */
const only =
  (source: 'hn' | 'se', handler: Handler): Handler =>
  (url, signal) =>
    (url.hostname === 'hn.algolia.com') === (source === 'hn')
      ? handler(url, signal)
      : usual(url, signal)

function setup(handler: Handler = usual) {
  const clock = { now: 1_000_000 }
  const fake = vi.fn<FetchLike>(async (url, init) => handler(new URL(url), init.signal))
  const sources = new Sources(fake, () => clock.now)
  const requests = () => fake.mock.calls.map(([url]) => new URL(url))
  return { sources, fake, clock, requests }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('a question', () => {
  it('is sent to both sources without its filler words, and once for the same words', async () => {
    const { sources, requests } = setup()
    await sources.search('How do I clean a cast iron pan', BOTH)
    await sources.search('clean cast iron pan', BOTH)
    const [hn, se, ...more] = requests()
    expect(hn.searchParams.get('query')).toBe('clean cast iron pan')
    expect(se.searchParams.get('q')).toBe('clean cast iron pan')
    expect(more).toEqual([])
  })
})

describe('Hacker News', () => {
  const first = async (over: object) => {
    const { sources } = setup(() => reply({ hits: [hit(over)] }))
    return (await sources.search('bread', HN)).lists[0][0]
  }

  it('asks for stories, with every word optional', async () => {
    const { sources, requests } = setup()
    await sources.search('  Sourdough & rye? ', HN)
    const [url] = requests()
    expect(url.origin + url.pathname).toBe('https://hn.algolia.com/api/v1/search')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      tags: 'story',
      hitsPerPage: '20',
      removeWordsIfNoResults: 'allOptional',
      query: 'Sourdough & rye?'
    })
  })

  it('links a story to its page and credits the discussion', async () => {
    expect(await first({})).toEqual({
      url: 'https://example.com/bread',
      title: 'Why bread rises',
      snippet: '',
      kind: 'discussion',
      date: Date.UTC(2025, 5, 1),
      facts: ['Shared 2025', '83 comments'],
      credit: { text: 'Hacker News', url: 'https://news.ycombinator.com/item?id=101' },
      siteLimit: 2
    })
  })

  it('links a story without a page to the discussion', async () => {
    for (const url of [undefined, null, '']) {
      const result = await first({ url })
      expect(result.url).toBe('https://news.ycombinator.com/item?id=101')
      expect(result.siteLimit).toBe(5)
    }
  })

  it('allows five results for a link that points at Hacker News', async () => {
    const result = await first({ url: 'https://news.ycombinator.com/item?id=7' })
    expect(result.siteLimit).toBe(5)
  })

  it('leaves out the comment count when there are none', async () => {
    const result = await first({ num_comments: 0 })
    expect(result.kind).toBe('link')
    expect(result.facts).toEqual(['Shared 2025'])
  })

  it('says "1 comment" for one, and takes the year in UTC', async () => {
    const result = await first({ num_comments: 1, created_at_i: Date.UTC(2024, 11, 31, 23, 59) / 1000 })
    expect(result.facts).toEqual(['Shared 2024', '1 comment'])
  })

  it('leaves out a date that is not valid', async () => {
    const result = await first({ created_at_i: 1e20 })
    expect(result.date).toBeNull()
    expect(result.facts).toEqual(['83 comments'])
  })

  it('keeps markup written in a title as text', async () => {
    const result = await first({ title: 'What <script> and &amp; mean' })
    expect(result.title).toBe('What <script> and &amp; mean')
  })

  it('cuts the story text to a plain snippet of 300 characters', async () => {
    const result = await first({ story_text: `<p>It&#x27;s <i>warm</i></p>${'🍞'.repeat(400)}` })
    expect(result.snippet.startsWith("It's warm 🍞")).toBe(true)
    expect(Array.from(result.snippet)).toHaveLength(300)
    expect(result.snippet.endsWith('🍞')).toBe(true)
  })

  it('skips unusable items and keeps the rest', async () => {
    const { sources } = setup(() =>
      reply({
        hits: [
          null,
          hit({ title: null }),
          hit({ title: '  ' }),
          hit({ url: 'javascript:alert(1)' }),
          hit({ url: 'not a link' }),
          hit({ objectID: undefined }),
          hit({ title: 'Good one' })
        ]
      })
    )
    const { lists, notes } = await sources.search('bread', HN)
    expect(lists[0].map((r) => r.title)).toEqual(['Good one'])
    expect(notes).toEqual([])
  })
})

describe('Stack Exchange', () => {
  const first = async (over: object) => {
    const { sources } = setup(() => reply({ items: [question(over)] }))
    return (await sources.search('pan', SE)).lists[0][0]
  }

  it('asks each site separately and returns a list for each', async () => {
    const { sources, requests } = setup()
    const { lists } = await sources.search('cast iron', {
      hackerNews: false,
      stackExchangeSites: ['cooking', 'diy']
    })
    expect(lists).toHaveLength(2)
    expect(requests().map((url) => url.searchParams.get('site'))).toEqual(['cooking', 'diy'])
    const [url] = requests()
    expect(url.origin + url.pathname).toBe('https://api.stackexchange.com/2.3/search/advanced')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      order: 'desc',
      sort: 'relevance',
      pagesize: '20',
      filter: 'withbody',
      site: 'cooking',
      q: 'cast iron'
    })
  })

  it('shows a question with its author and licence', async () => {
    expect(await first({})).toEqual({
      url: 'https://cooking.stackexchange.com/questions/1/cleaning',
      title: 'Cleaning a cast iron pan',
      snippet: 'How do I clean it?',
      kind: 'discussion',
      date: Date.UTC(2017, 2, 1),
      facts: ['Asked 2017', '2 answers'],
      credit: {
        text: 'Bonnie on cooking.stackexchange.com, CC BY-SA 3.0',
        url: 'https://cooking.stackexchange.com/questions/1/cleaning'
      },
      siteLimit: 5
    })
  })

  it('leaves out a date that is not valid', async () => {
    const result = await first({ creation_date: 1e20 })
    expect(result.date).toBeNull()
    expect(result.facts).toEqual(['2 answers'])
  })

  it('unescapes the title and author once', async () => {
    const result = await first({
      title: 'Is &lt;script&gt; &amp;amp; safe?',
      owner: { display_name: 'Zo&#235;' }
    })
    expect(result.title).toBe('Is <script> &amp; safe?')
    expect(result.credit.text).toBe('Zoë on cooking.stackexchange.com, CC BY-SA 3.0')
  })

  it('leaves out a missing author or licence', async () => {
    expect((await first({ owner: undefined })).credit.text).toBe(
      'cooking.stackexchange.com, CC BY-SA 3.0'
    )
    expect((await first({ content_license: undefined })).credit.text).toBe(
      'Bonnie on cooking.stackexchange.com'
    )
  })

  it('counts answers', async () => {
    const none = await first({ answer_count: 0 })
    expect(none.kind).toBe('link')
    expect(none.facts).toEqual(['Asked 2017'])
    expect((await first({ answer_count: 1 })).facts).toEqual(['Asked 2017', '1 answer'])
  })

  it('cuts the body to a plain snippet of at most 300 characters', async () => {
    const result = await first({ body: `<p>${'word <b>bold</b> '.repeat(100)}</p>` })
    expect(result.snippet.length).toBeLessThanOrEqual(300)
    expect(result.snippet).toMatch(/^word bold word/)
    expect(result.snippet).not.toContain('<')
  })

  it('skips unusable items and keeps the rest', async () => {
    const { sources } = setup(() =>
      reply({
        items: [
          null,
          question({ title: undefined }),
          question({ link: undefined }),
          question({ link: 'ftp://example.com/x' }),
          question({ title: 'Good one' })
        ]
      })
    )
    const { lists } = await sources.search('pan', SE)
    expect(lists[0].map((r) => r.title)).toEqual(['Good one'])
  })
})

describe('failures', () => {
  const hang: Handler = (_url, signal) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')))
    })

  it('gives up on a silent source after 3 seconds', async () => {
    let aborted: AbortSignal | undefined
    const { sources } = setup(
      only('hn', (url, signal) => {
        aborted = signal
        return hang(url, signal)
      })
    )
    const done = vi.fn()
    const search = sources.search('bread', BOTH)
    void search.then(done)

    await vi.advanceTimersByTimeAsync(2999)
    expect(done).not.toHaveBeenCalled()
    expect(aborted?.aborted).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    expect(aborted?.aborted).toBe(true)
    const outcome = await search
    expect(outcome.lists).toHaveLength(1)
    expect(outcome.notes).toEqual(['Hacker News did not respond.'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('counts reading the reply in the 3 seconds', async () => {
    const stalled = new Response(new ReadableStream(), { status: 200 })
    const { sources } = setup(() => stalled)
    const search = sources.search('bread', HN)
    await vi.advanceTimersByTimeAsync(3000)
    expect(await search).toEqual({
      asked: 1,
      lists: [],
      notes: ['Hacker News did not respond.']
    })
  })

  it('leaves no timer behind after a prompt reply', async () => {
    const { sources } = setup()
    await sources.search('bread', BOTH)
    expect(vi.getTimerCount()).toBe(0)
  })

  const broken: [string, Handler][] = [
    ['an HTTP error', () => reply({ hits: [], items: [] }, 500)],
    ['invalid JSON', () => new Response('<html>')],
    ['no results field', () => reply({})],
    ['a reply that is not an object', () => reply(null)],
    ['no connection', () => Promise.reject(new TypeError('fetch failed'))]
  ]

  it.each(broken)('notes %s', async (_name, handler) => {
    const { sources } = setup(only('hn', handler))
    const outcome = await sources.search('bread', BOTH)
    expect(outcome.lists).toHaveLength(1)
    expect(outcome.notes).toEqual(['Hacker News did not respond.'])

    const se = await setup(only('se', handler)).sources.search('bread', BOTH)
    expect(se.lists).toHaveLength(1)
    expect(se.notes).toEqual(['Stack Exchange did not respond.'])
  })

  it('says how many were asked when none answers', async () => {
    const { sources } = setup(() => reply({}, 500))
    expect(await sources.search('bread', BOTH)).toEqual({
      asked: 2,
      lists: [],
      notes: ['Hacker News did not respond.', 'Stack Exchange did not respond.']
    })
  })

  it('names the Stack Exchange sites that fail when another answers', async () => {
    const { sources } = setup((url, signal) =>
      url.searchParams.get('site') === 'diy' ? usual(url, signal) : reply({}, 500)
    )
    const sites = { hackerNews: true, stackExchangeSites: ['cooking', 'diy', 'gardening'] }
    expect(await sources.search('bread', sites)).toMatchObject({
      asked: 4,
      notes: [
        'Hacker News did not respond.',
        'Stack Exchange (cooking) did not respond.',
        'Stack Exchange (gardening) did not respond.'
      ]
    })
  })

  it('notes Stack Exchange once when none of its sites answers', async () => {
    const { sources } = setup(only('se', () => reply({}, 500)))
    const sites = { hackerNews: true, stackExchangeSites: ['cooking', 'diy', 'gardening'] }
    expect((await sources.search('bread', sites)).notes).toEqual(['Stack Exchange did not respond.'])
  })

  it('asks nothing when every source is off', async () => {
    const { sources, fake } = setup()
    expect(await sources.search('bread', { hackerNews: false, stackExchangeSites: [] })).toEqual({
      asked: 0,
      lists: [],
      notes: []
    })
    expect(fake).not.toHaveBeenCalled()
  })

  it('names an unknown site, and asks about it again next time', async () => {
    const { sources, fake } = setup((url) =>
      url.searchParams.get('site') === 'nosuch'
        ? refusal('bad_parameter', 'No site found for name `nosuch`')
        : reply({}, 500)
    )
    const sites = { hackerNews: false, stackExchangeSites: ['nosuch', 'cooking'] }
    expect((await sources.search('bread', sites)).notes).toEqual([
      'Stack Exchange has no site called "nosuch".',
      'Stack Exchange did not respond.'
    ])
    await sources.search('bread', sites)
    expect(fake).toHaveBeenCalledTimes(4)
  })

  it('treats another bad parameter as no response', async () => {
    const { sources } = setup(() => refusal('bad_parameter', 'pagesize'))
    expect((await sources.search('bread', SE)).notes).toEqual(['Stack Exchange did not respond.'])
  })
})

describe('daily limit and pauses', () => {
  const spent: Handler = () => reply({ items: [question()], quota_remaining: 0 })

  it('shows the last allowed reply, then stops asking for 24 hours', async () => {
    const { sources, fake, clock } = setup(spent)
    const last = await sources.search('bread', SE)
    expect(last.lists[0]).toHaveLength(1)
    expect(last.notes).toEqual([])

    clock.now += DAY - 1
    const skipped = await sources.search('rye', {
      hackerNews: false,
      stackExchangeSites: ['cooking', 'diy']
    })
    expect(skipped).toEqual({ asked: 2, lists: [], notes: [LIMIT] })
    expect(fake).toHaveBeenCalledTimes(1)

    expect((await sources.search('bread', SE)).lists).toEqual(last.lists)
    expect(fake).toHaveBeenCalledTimes(1)

    clock.now += 1
    await sources.search('rye', SE)
    expect(fake).toHaveBeenCalledTimes(2)
  })

  it('takes a throttle refusal as the daily limit', async () => {
    const { sources, fake } = setup(
      only('se', () => refusal('throttle_violation', 'too many requests'))
    )
    expect((await sources.search('bread', BOTH)).notes).toEqual([LIMIT])
    const next = await sources.search('rye', BOTH)
    expect(next.notes).toEqual([LIMIT])
    expect(next.lists).toHaveLength(1)
    expect(fake).toHaveBeenCalledTimes(3)
  })

  const refused =
    (extra: object): Handler =>
    () =>
      reply({ error_id: 502, error_name: 'temporarily_unavailable', ...extra }, 400)

  const held: [string, object, string][] = [
    ['a spent allowance', { quota_remaining: 0 }, LIMIT],
    ['a backoff', { backoff: 10 }, PAUSE],
    ['both', { quota_remaining: 0, backoff: 10 }, LIMIT]
  ]

  it.each(held)('says why at once when a refusal reports %s', async (_name, extra, note) => {
    const { sources, fake } = setup(refused(extra))
    expect((await sources.search('bread', SE)).notes).toEqual([note])
    expect((await sources.search('rye', SE)).notes).toEqual([note])
    expect(fake).toHaveBeenCalledTimes(1)
  })

  it('still names an unknown site when the refusal also asks for a pause', async () => {
    const { sources } = setup(() =>
      reply(
        {
          error_name: 'bad_parameter',
          error_message: 'No site found for name `cooking`',
          backoff: 10
        },
        400
      )
    )
    expect((await sources.search('bread', SE)).notes).toEqual([
      'Stack Exchange has no site called "cooking".'
    ])
  })

  it('pauses for as long as it is asked to', async () => {
    const { sources, fake, clock } = setup(() => reply({ items: [question()], backoff: 10 }))
    expect((await sources.search('bread', SE)).notes).toEqual([])

    clock.now += 9999
    expect(await sources.search('rye', SE)).toEqual({ asked: 1, lists: [], notes: [PAUSE] })
    expect((await sources.search('bread', SE)).lists).toHaveLength(1)
    expect(fake).toHaveBeenCalledTimes(1)

    clock.now += 1
    expect((await sources.search('rye', SE)).lists).toHaveLength(1)
    expect(fake).toHaveBeenCalledTimes(2)
  })
})

describe('memory', () => {
  it('asks once for the same search, however it is typed or combined', async () => {
    const { sources, fake } = setup()
    const first = await sources.search('Bread', BOTH)
    const again = await sources.search('  bread ', BOTH)
    await sources.search('BREAD', HN)
    await sources.search('bread', SE)
    expect(again).toEqual(first)
    expect(fake).toHaveBeenCalledTimes(2)
  })

  it('asks once when the same search runs twice at once', async () => {
    const { sources, fake } = setup()
    const [a, b] = await Promise.all([
      sources.search('bread', BOTH),
      sources.search('bread', BOTH)
    ])
    expect(a).toEqual(b)
    expect(fake).toHaveBeenCalledTimes(2)
  })

  it('does not remember failures', async () => {
    let down = true
    const { sources, fake } = setup((url, signal) => (down ? reply({}, 500) : usual(url, signal)))
    await sources.search('bread', BOTH)
    down = false
    const outcome = await sources.search('bread', BOTH)
    expect(outcome.lists).toHaveLength(2)
    expect(outcome.notes).toEqual([])
    expect(fake).toHaveBeenCalledTimes(4)
  })

  it('forgets the oldest of more than 100 entries', async () => {
    const { sources, fake } = setup()
    for (let i = 0; i < 100; i++) await sources.search(`q${i}`, HN)
    await sources.search('q0', HN)
    expect(fake).toHaveBeenCalledTimes(100)

    await sources.search('q100', HN)
    await sources.search('q1', HN)
    expect(fake).toHaveBeenCalledTimes(101)
    await sources.search('q0', HN)
    expect(fake).toHaveBeenCalledTimes(102)
  })

  it('loses no remembered reply to requests that fail', async () => {
    let handler = usual
    const { sources, fake } = setup((url, signal) => handler(url, signal))
    for (let i = 0; i < 100; i++) await sources.search(`q${i}`, HN)

    handler = () => reply({}, 500)
    await sources.search('broken', HN)
    await sources.search('broken too', HN)
    handler = () => refusal('throttle_violation', 'too many requests')
    await sources.search('refused', SE)
    await sources.search('skipped', SE)
    expect(fake).toHaveBeenCalledTimes(103)

    await sources.search('q0', HN)
    expect(fake).toHaveBeenCalledTimes(103)

    handler = usual
    await sources.search('q100', HN)
    await sources.search('q1', HN)
    expect(fake).toHaveBeenCalledTimes(104)
    await sources.search('q0', HN)
    expect(fake).toHaveBeenCalledTimes(105)
  })

  it('asks nothing for an empty search', async () => {
    const { sources, fake } = setup()
    expect(await sources.search('   ', BOTH)).toEqual({ asked: 0, lists: [], notes: [] })
    expect(fake).not.toHaveBeenCalled()
  })
})
