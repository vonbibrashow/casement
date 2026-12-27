import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAiSites } from './aiSites'
import type { FetchLike } from './sources'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 27)
const SHIPPED = '0.0.0.0 shipped.example\n'
const list = (name: string, count = 500) =>
  Array.from({ length: count }, (_, i) => `0.0.0.0 ${name}${i}.example\n`).join('')

let folder: string
let file: string
let now: number
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'casement-ai-sites-'))
  file = join(folder, 'ai-blocklist.txt')
  now = NOW
})
afterEach(() => rm(folder, { recursive: true, force: true }))

async function save(text: string, daysOld: number): Promise<void> {
  await writeFile(file, text)
  const saved = new Date(NOW - daysOld * DAY_MS)
  await utimes(file, saved, saved)
}

function setup(reply: FetchLike = async () => new Response(list('new'))) {
  const fetch = vi.fn(reply)
  const aiSites = createAiSites({ shipped: SHIPPED, file, fetch, now: () => now })
  return { fetch, aiSites }
}

/** Long enough for a refresh that has its reply to finish or fail. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100))

describe('the list in use', () => {
  it('is the shipped one when none is saved', () => {
    const { aiSites } = setup()
    expect([...aiSites()]).toEqual(['shipped.example'])
  })

  it('is the saved one, asking for nothing while it is under a week old', async () => {
    await save(list('saved'), 6)
    const { aiSites, fetch } = setup()

    expect(aiSites().has('saved0.example')).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['has too few sites', list('saved', 499)],
    ['is too large', list('saved') + '#'.repeat(5 * 1024 * 1024)]
  ])('is the shipped one when the saved one %s, which is then replaced', async (_why, text) => {
    await save(text, 1)
    const { aiSites } = setup()

    expect([...aiSites()]).toEqual(['shipped.example'])
    await vi.waitFor(() => expect(aiSites().has('new0.example')).toBe(true))
  })
})

describe('the refresh', () => {
  it('does nothing until the list is asked for', async () => {
    const { fetch } = setup()
    await settle()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('replaces a copy over a week old, which is used meanwhile', async () => {
    await save(list('saved'), 8)
    const { aiSites, fetch } = setup()

    expect(aiSites().has('saved0.example')).toBe(true)
    await vi.waitFor(() => expect(aiSites().has('new0.example')).toBe(true))

    expect(aiSites().has('saved0.example')).toBe(false)
    expect(await readFile(file, 'utf8')).toBe(list('new'))
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://raw.githubusercontent.com/laylavish/uBlockOrigin-HUGE-AI-Blocklist/main/noai_hosts.txt'
    ])
  })

  it('comes again a week after the last one', async () => {
    const { aiSites, fetch } = setup()
    aiSites()
    await vi.waitFor(() => expect(aiSites().has('new0.example')).toBe(true))

    now += 7 * DAY_MS
    aiSites()
    expect(fetch).toHaveBeenCalledTimes(1)
    now += 1
    aiSites()
    expect(fetch).toHaveBeenCalledTimes(2)
    await settle()
  })

  it('replaces a copy dated in the future', async () => {
    await save(list('saved'), -30)
    const { aiSites, fetch } = setup()
    aiSites()
    expect(fetch).toHaveBeenCalledTimes(1)
    await settle()
  })

  it('runs once at a time', () => {
    const { aiSites, fetch } = setup(() => new Promise(() => {}))
    aiSites()
    aiSites()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each<[string, FetchLike]>([
    ['cannot connect', async () => Promise.reject(new Error('offline'))],
    ['is refused', async () => new Response(list('new'), { status: 503 })],
    ['has too few sites', async () => new Response(list('new', 499))]
  ])('keeps the old list and waits a day when it %s', async (_why, reply) => {
    const log = vi.spyOn(console, 'error')
    await save(list('saved'), 8)
    const { aiSites, fetch } = setup(reply)

    aiSites()
    await settle()
    now += DAY_MS - 1
    expect(aiSites().has('saved0.example')).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(await readFile(file, 'utf8')).toBe(list('saved'))
    expect(log).not.toHaveBeenCalled()

    now += 1
    aiSites()
    expect(fetch).toHaveBeenCalledTimes(2)
    await settle()
  })

  it('stops reading a reply that reaches 5 MB', async () => {
    const megabyte = new TextEncoder().encode(list('new').padEnd(1024 * 1024, '#'))
    let sent = 0
    const cancelled = vi.fn()
    const endless = new ReadableStream({
      pull: (controller) => {
        sent++
        controller.enqueue(megabyte)
      },
      cancel: cancelled
    })
    const { aiSites } = setup(async () => new Response(endless))

    aiSites()
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalled())

    expect(sent).toBeLessThan(8)
    expect([...aiSites()]).toEqual(['shipped.example'])
    await expect(stat(file)).rejects.toThrow()
  })

  it.each<[string, FetchLike]>([
    ['never starts', () => new Promise(() => {})],
    [
      'starts and then stalls',
      async () =>
        new Response(
          new ReadableStream({ start: (body) => body.enqueue(new TextEncoder().encode(SHIPPED)) })
        )
    ]
  ])('gives up on a reply that %s, and tries again a day later', async (_what, reply) => {
    vi.useFakeTimers()
    try {
      const { aiSites, fetch } = setup(reply)
      aiSites()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(fetch.mock.calls[0][1].signal.aborted).toBe(true)

      now += DAY_MS
      aiSites()
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
