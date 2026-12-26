import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// Stands in for the profile folder; a fresh temporary directory per test.
let dir: string
// Re-imported per test: history lives in module memory.
let history: typeof import('./history')

// Makes every attempt to replace a file fail, and in-place writes stop half way.
const disk = vi.hoisted(() => ({ failing: false }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    writeFile: async (file: string, data: string, encoding?: BufferEncoding) => {
      await real.writeFile(file, disk.failing ? data.slice(0, data.length / 2) : data, encoding)
      if (disk.failing) throw new Error('crashed')
    },
    rename: async (from: string, to: string) => {
      if (disk.failing) throw new Error('crashed')
      await real.rename(from, to)
    }
  }
})
vi.mock('electron', () => ({ app: { getPath: () => dir } }))
vi.mock('./settings', () => ({ getSettings: () => ({ historyEnabled: true, historyRetentionDays: 0 }) }))

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'casement-history-'))
  disk.failing = false
  vi.resetModules()
  history = await import('./history')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const urlsOnDisk = async (): Promise<string[]> =>
  (JSON.parse(await readFile(join(dir, 'history.json'), 'utf8')) as { url: string }[]).map((e) => e.url)

it('keeps the old history when a save is cut short, without rejecting', async () => {
  await history.recordVisit('https://a.test/', 'A')
  await history.flushHistory()
  await history.recordVisit('https://b.test/', 'B')
  disk.failing = true
  await history.flushHistory()
  expect(await urlsOnDisk()).toEqual(['https://a.test/'])
  disk.failing = false
  await history.flushHistory()
  expect(await urlsOnDisk()).toEqual(['https://a.test/', 'https://b.test/'])
})
