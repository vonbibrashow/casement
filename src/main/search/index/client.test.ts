import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IndexStatus } from '@shared/types'
import type { SourceResult } from '../types'
import { IndexClient, type IndexProcess } from './client'
import type { FromIndex, ToIndex } from './messages'

const SECOND = 1000
const MINUTE = 60 * SECOND
const COUNTS = { feeds: 47_000, visited: 120, posts: 1500, bytes: 5000 }
const NONE = { feeds: 0, visited: 0, posts: 0, bytes: 0 }

class FakeProcess extends EventEmitter {
  sent: ToIndex[] = []
  started = true
  killed = false
  postMessage(message: ToIndex): void {
    this.sent.push(message)
  }
  kill(): boolean {
    this.killed = this.started
    return this.started
  }
  starts(): void {
    this.started = true
    this.emit('spawn')
  }
  says(message: FromIndex): void {
    this.emit('message', message)
  }
  exits(code = 1): void {
    this.emit('exit', code)
  }
  get searches(): number[] {
    return this.sent.flatMap((message) => (message.kind === 'search' ? [message.id] : []))
  }
}

let processes: FakeProcess[]
let hasIndex: boolean
let spawn: () => IndexProcess
let client: IndexClient

beforeEach(() => {
  vi.useFakeTimers()
  processes = []
  hasIndex = false
  spawn = () => {
    const started = new FakeProcess()
    processes.push(started)
    return started
  }
  client = new IndexClient({ spawn: () => spawn(), now: Date.now, hasIndex: () => hasIndex })
})
afterEach(() => vi.useRealTimers())

const latest = (): FakeProcess => processes.at(-1)!
const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
const found = (title: string): SourceResult[] => [{ title } as SourceResult]

/** What became of a promise: 'waiting', 'failed' or its value. */
function watch<T>(promise: Promise<T>): () => T | 'waiting' | 'failed' {
  let state: T | 'waiting' | 'failed' = 'waiting'
  promise.then(
    (value) => (state = value),
    () => (state = 'failed')
  )
  return () => state
}

describe('starting', () => {
  it('starts nothing for another search engine without an index', async () => {
    client.configure('not-chosen', 2000)
    await pass(MINUTE)
    expect(processes).toHaveLength(0)
    expect(client.status()).toEqual({ ...NONE, pause: 'not-chosen' })
  })

  it.each(['paused', 'proxy', 'battery'] as const)('makes no empty index while %s', (pause) => {
    client.configure(pause, 2000)
    expect(processes).toHaveLength(0)
  })

  it('starts one process, and tells it of every change', () => {
    client.configure(null, 2000)
    client.configure(null, 500)
    client.configure('battery', 500)
    expect(processes).toHaveLength(1)
    expect(latest().sent).toEqual([
      { kind: 'configure', run: true, perDay: 2000 },
      { kind: 'configure', run: true, perDay: 500 },
      { kind: 'configure', run: false, perDay: 500 }
    ])
  })

  it('starts for an index that is there, without letting it grow', () => {
    hasIndex = true
    client.configure('paused', 2000)
    expect(latest().sent).toEqual([{ kind: 'configure', run: false, perDay: 2000 }])
  })
})

describe('status', () => {
  it('gives the counts, and the reason of the main process before that of the index', () => {
    const seen: IndexStatus[] = []
    client.onStatus((status) => seen.push(status))
    client.configure(null, 2000)
    latest().says({ kind: 'status', ...COUNTS, stopped: 'daily-limit' })
    expect(client.status()).toEqual({ ...COUNTS, pause: 'daily-limit' })
    client.configure('battery', 2000)
    expect(client.status()).toEqual({ ...COUNTS, pause: 'battery' })
    expect(seen.map(({ pause }) => pause)).toEqual([null, 'daily-limit', 'battery'])
  })

  it('reaches every listener, and is no trouble when one of them fails', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const seen: IndexStatus[] = []
    client.onStatus(() => {
      throw new Error('private')
    })
    client.onStatus((status) => seen.push(status))
    client.configure(null, 2000)
    latest().exits()
    await pass(SECOND)
    expect(seen).toHaveLength(3)
    expect(processes).toHaveLength(2)
    expect(logged).toHaveBeenCalledTimes(3)
    expect(JSON.stringify(logged.mock.calls)).not.toContain('private')
    logged.mockRestore()
  })
})

describe('search', () => {
  it('gives each search its own answer', async () => {
    client.configure(null, 2000)
    const rye = client.search('rye')
    const oats = client.search('oats')
    const barley = client.search('barley')
    expect(latest().sent.slice(1)).toMatchObject([{ query: 'rye' }, { query: 'oats' }, { query: 'barley' }])
    const [first, second, third] = latest().searches
    latest().says({ kind: 'results', id: second, results: found('Oats') })
    latest().says({ kind: 'search-failed', id: third })
    latest().says({ kind: 'results', id: first, results: found('Rye') })
    await expect(rye).resolves.toEqual(found('Rye'))
    await expect(oats).resolves.toEqual(found('Oats'))
    await expect(barley).rejects.toThrow()
  })

  it('gives up after 3 seconds and ignores a late answer', async () => {
    client.configure(null, 2000)
    const search = client.search('secret words')
    const state = watch(search)
    await pass(3 * SECOND - 1)
    expect(state()).toBe('waiting')
    await pass(1)
    expect(state()).toBe('failed')
    const error = await search.catch((reason: Error) => reason)
    expect(String(error)).not.toContain('secret')
    latest().says({ kind: 'results', id: latest().searches[0], results: found('Late') })
    const next = watch(client.search('oats'))
    await pass(0)
    expect(next()).toBe('waiting')
  })

  it('finds nothing at once when there is no index and no process', async () => {
    client.configure('paused', 2000)
    await expect(client.search('rye')).resolves.toEqual([])
    expect(processes).toHaveLength(0)
  })

  it('starts the process for an index that is there', () => {
    client.configure('not-chosen', 2000)
    hasIndex = true
    void client.search('rye')
    expect(latest().sent).toMatchObject([{ kind: 'configure', run: false }, { kind: 'search', query: 'rye' }])
  })
})

describe('whether there may be posts', () => {
  it('is told by the last report', () => {
    hasIndex = true
    client.configure(null, 2000)
    latest().says({ kind: 'status', ...COUNTS, posts: 0, stopped: null })
    expect(client.mayHavePosts()).toBe(false)
    latest().says({ kind: 'status', ...COUNTS, stopped: null })
    latest().exits()
    expect(client.mayHavePosts()).toBe(true)
  })

  it('is told by the file until there is a report', () => {
    client.configure(null, 2000)
    expect(client.mayHavePosts()).toBe(false)
    hasIndex = true
    expect(client.mayHavePosts()).toBe(true)
    expect(client.status()).toEqual({ ...NONE, pause: null })
  })

  it('is not known from the time before a deletion', () => {
    client.configure(null, 2000)
    latest().says({ kind: 'status', ...COUNTS, stopped: null })
    void client.deleteIndex()
    latest().exits(0)
    expect(client.mayHavePosts()).toBe(false)
    // A new one that has not said anything yet.
    hasIndex = true
    expect(client.mayHavePosts()).toBe(true)
  })
})

describe('a crash', () => {
  beforeEach(() => {
    hasIndex = true
    client.configure(null, 2000)
  })

  it('fails the waiting searches at once, and new ones until the restart', async () => {
    const waiting = watch(client.search('rye'))
    latest().exits()
    const during = watch(client.search('oats'))
    await pass(0)
    expect([waiting(), during()]).toEqual(['failed', 'failed'])
    expect(processes).toHaveLength(1)
  })

  it('is followed by a restart after 1, 5 and 30 seconds with the last configuration', async () => {
    latest().says({ kind: 'status', ...COUNTS, stopped: 'offline' })
    for (const [i, wait] of [SECOND, 5 * SECOND, 30 * SECOND].entries()) {
      latest().exits()
      // A change meanwhile does not shorten the wait.
      client.configure(null, 5000)
      expect(client.status()).toEqual({ ...COUNTS, pause: null })
      await pass(wait - 1)
      expect(processes).toHaveLength(i + 1)
      await pass(1)
      expect(processes).toHaveLength(i + 2)
      expect(latest().sent).toEqual([{ kind: 'configure', run: true, perDay: 5000 }])
    }
  })

  it('counts as failed for good the fourth time within 10 minutes', async () => {
    const seen: IndexStatus[] = []
    client.onStatus((status) => seen.push(status))
    for (let i = 0; i < 4; i++) {
      latest().exits()
      await pass(MINUTE)
    }
    expect(processes).toHaveLength(4)
    expect(seen.at(-1)!.pause).toBe('failed')
    client.configure(null, 500)
    client.configure('paused', 500)
    await expect(client.search('rye')).rejects.toThrow()
    await pass(60 * MINUTE)
    expect(processes).toHaveLength(4)
    expect(client.status().pause).toBe('failed')
  })

  it('is forgotten after 10 minutes', async () => {
    for (let i = 0; i < 6; i++) {
      latest().exits()
      await pass(4 * MINUTE)
    }
    expect(processes).toHaveLength(7)
    await pass(10 * MINUTE)
    latest().exits()
    await pass(SECOND)
    expect(processes).toHaveLength(8)
  })

  it('includes a process that cannot be started', async () => {
    let tries = 0
    spawn = () => {
      tries++
      throw new Error('no')
    }
    latest().exits()
    await pass(MINUTE)
    expect(tries).toBe(3)
    expect(client.status().pause).toBe('failed')
  })

  it('brings no restart when there is nothing to do any more', async () => {
    latest().exits()
    hasIndex = false
    client.configure('not-chosen', 2000)
    await pass(MINUTE)
    expect(processes).toHaveLength(1)
  })
})

describe('deleteIndex', () => {
  beforeEach(() => {
    hasIndex = true
    client.configure(null, 2000)
    latest().says({ kind: 'status', ...COUNTS, stopped: null })
    client.configure('paused', 2000)
  })

  it('resolves when the process has gone, with zeros and no new process', async () => {
    const seen: IndexStatus[] = []
    client.onStatus((status) => seen.push(status))
    const done = watch(client.deleteIndex())
    expect(latest().sent.at(-1)).toEqual({ kind: 'delete' })
    expect(seen).toEqual([{ ...COUNTS, pause: 'deleting' }])
    client.configure('paused', 2000)
    await expect(client.search('rye')).resolves.toEqual([])
    expect(done()).toBe('waiting')
    hasIndex = false
    latest().exits(0)
    await pass(0)
    expect(done()).toBeUndefined()
    expect(client.status()).toEqual({ ...NONE, pause: 'paused' })
    expect(seen.at(-1)).toEqual(client.status())
    latest().says({ kind: 'status', ...COUNTS, stopped: null })
    expect(client.status()).toMatchObject(NONE)
    await pass(MINUTE)
    expect(processes).toHaveLength(1)
    client.configure(null, 2000)
    expect(processes).toHaveLength(2)
  })

  it('starts a process just for it when none runs, even after failing for good', async () => {
    for (let i = 0; i < 4; i++) {
      latest().exits()
      await pass(MINUTE)
    }
    const done = watch(client.deleteIndex())
    expect(processes).toHaveLength(5)
    expect(latest().sent).toEqual([{ kind: 'delete' }])
    latest().exits(0)
    await pass(0)
    expect(done()).toBeUndefined()
    expect(client.status()).toEqual({ ...NONE, pause: 'failed' })
  })

  it('takes the place of a restart that is due', async () => {
    latest().exits()
    void client.deleteIndex()
    expect(processes).toHaveLength(2)
    latest().exits(0)
    await pass(MINUTE)
    expect(processes).toHaveLength(2)
  })

  it('rejects when the files stay, keeps the counts and is no crash', async () => {
    for (let i = 0; i < 5; i++) {
      const deletion = client.deleteIndex()
      latest().exits(1)
      await expect(deletion).rejects.toThrow('could not be deleted')
    }
    expect(client.status()).toEqual({ ...COUNTS, pause: 'paused' })
    await pass(MINUTE)
    expect(processes).toHaveLength(5)
    // The index is still there to be searched.
    void client.search('rye').catch(() => {})
    expect(latest().sent).toMatchObject([{ kind: 'configure' }, { kind: 'search' }])
  })

  it('has zeros when it failed but left no index', async () => {
    const deletion = client.deleteIndex()
    hasIndex = false
    latest().exits(1)
    await expect(deletion).rejects.toThrow('could not be deleted')
    expect(client.status()).toEqual({ ...NONE, pause: 'paused' })
  })

  it('gives up after 30 seconds and ends the process', async () => {
    const state = watch(client.deleteIndex())
    await pass(30 * SECOND - 1)
    expect([state(), latest().killed]).toEqual(['waiting', false])
    await pass(1)
    expect([state(), latest().killed]).toEqual(['failed', true])
    latest().exits(1)
    expect(client.status()).toEqual({ ...COUNTS, pause: 'paused' })
    await pass(MINUTE)
    expect(processes).toHaveLength(1)
    // The next one has 30 seconds of its own.
    const next = watch(client.deleteIndex())
    expect(processes).toHaveLength(2)
    latest().exits(0)
    await pass(MINUTE)
    expect(next()).toBeUndefined()
    expect(latest().killed).toBe(false)
  })

  it('rejects when no process can be started', async () => {
    latest().exits()
    spawn = () => {
      throw new Error('no')
    }
    await expect(client.deleteIndex()).rejects.toThrow()
  })

  it('lets indexing start again only if told to meanwhile', async () => {
    client.configure(null, 2000)
    void client.deleteIndex()
    latest().exits(0)
    await pass(MINUTE)
    expect(processes).toHaveLength(1)

    void client.deleteIndex()
    client.configure(null, 500)
    expect(latest().sent).toEqual([{ kind: 'delete' }])
    latest().exits(0)
    expect(processes).toHaveLength(3)
    expect(latest().sent).toEqual([{ kind: 'configure', run: true, perDay: 500 }])
  })

  it('asks once when called twice', async () => {
    const both = watch(Promise.all([client.deleteIndex(), client.deleteIndex()]))
    expect(latest().sent.filter(({ kind }) => kind === 'delete')).toHaveLength(1)
    latest().exits(0)
    await pass(0)
    expect(both()).toEqual([undefined, undefined])
  })
})

describe('stop', () => {
  it('ends the process, everything waiting and every timer', async () => {
    client.configure(null, 2000)
    const search = watch(client.search('rye'))
    const deletion = watch(client.deleteIndex())
    client.stop()
    await pass(0)
    expect(latest().killed).toBe(true)
    expect([search(), deletion()]).toEqual(['failed', 'failed'])
    latest().exits(0)
    client.configure(null, 2000)
    expect(vi.getTimerCount()).toBe(0)
    expect(processes).toHaveLength(1)
  })

  it('cancels a restart', () => {
    client.configure(null, 2000)
    latest().exits()
    client.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ends a process that is still starting as soon as it has started', () => {
    client.configure(null, 2000)
    latest().started = false
    void client.stop()
    expect(latest().killed).toBe(false)
    latest().starts()
    expect(latest().killed).toBe(true)
  })

  it('resolves when the process has gone, also for a second call', async () => {
    client.configure(null, 2000)
    const both = watch(Promise.all([client.stop(), client.stop()]))
    await pass(MINUTE)
    expect(both()).toBe('waiting')
    latest().exits(1)
    await pass(0)
    expect(both()).toEqual([undefined, undefined])
  })

  it('resolves at once without a process', async () => {
    const state = watch(client.stop())
    await pass(0)
    expect(state()).toBeUndefined()
  })

  it('lets nothing start a process for a deletion', async () => {
    hasIndex = true
    void client.stop()
    await expect(client.deleteIndex()).rejects.toThrow()
    expect(processes).toHaveLength(0)
  })
})
