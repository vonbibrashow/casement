import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '@shared/types'

// Stands in for the profile folder; a fresh temporary directory per test.
let dir: string
let workspaceFile: string
// Re-imported per test: persistence remembers a failed backup between calls.
let loadApp: typeof import('./persistence').loadApp
let saveApp: typeof import('./persistence').saveApp

// Failures to inject, standing in for Windows file locks and a full disk.
const faults = vi.hoisted(() => ({
  reads: [] as string[],
  readCount: 0,
  copy: null as string | null,
  // Applied to the next mkdir only.
  mkdir: null as (() => Promise<void>) | null
}))
const fsError = (code: string): Error => Object.assign(new Error(code), { code })

vi.mock('electron', () => ({ app: { getPath: () => dir } }))
// The real filesystem unless a test has asked for a failure.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    readFile: async (...args: Parameters<typeof real.readFile>) => {
      faults.readCount++
      const code = faults.reads.shift()
      if (code) throw fsError(code)
      return real.readFile(...args)
    },
    mkdir: async (...args: Parameters<typeof real.mkdir>) => {
      const fault = faults.mkdir
      faults.mkdir = null
      await fault?.()
      return real.mkdir(...args)
    },
    copyFile: async (...args: Parameters<typeof real.copyFile>) => {
      if (faults.copy) throw fsError(faults.copy)
      return real.copyFile(...args)
    }
  }
})

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'casement-persist-'))
  workspaceFile = join(dir, 'workspace.json')
  Object.assign(faults, { reads: [], readCount: 0, copy: null, mkdir: null })
  vi.resetModules()
  ;({ loadApp, saveApp } = await import('./persistence'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

const backups = async (): Promise<string[]> => {
  const names = (await readdir(dir)).filter((f) => /^workspace\.unreadable-\d+\.json$/.test(f))
  return Promise.all(names.map((f) => readFile(join(dir, f), 'utf8')))
}
const quietLog = () => vi.spyOn(console, 'error').mockImplementation(() => {})
// One first try plus five retries, all locked.
const alwaysLocked = (): string[] => Array(6).fill('EBUSY')

const state: AppState = {
  version: 3,
  workspaces: [
    { id: 'w', name: 'W', icon: 'i', layout: { type: 'panel', id: 'p' }, panels: {}, focusedPanelId: null }
  ],
  activeWorkspaceId: 'w'
}

describe('loadApp', () => {
  it.each(['{"version":3,"works', '{"version":99}'])('backs up an unreadable workspace: %s', async (raw) => {
    await writeFile(workspaceFile, raw)
    expect(await loadApp()).toBeNull()
    const backup = (await readdir(dir)).find((f) => /^workspace\.unreadable-\d+\.json$/.test(f))!
    expect(await readFile(join(dir, backup), 'utf8')).toBe(raw)
  })

  it('makes no backup on first run', async () => {
    expect(await loadApp()).toBeNull()
    expect(await readdir(dir)).toEqual([])
  })

  it('still returns null when the backup cannot be made', async () => {
    await writeFile(workspaceFile, '{')
    faults.copy = 'ENOSPC'
    const logged = quietLog()
    expect(await loadApp()).toBeNull()
    expect(logged).toHaveBeenCalled()
  })

  it.each(['EPERM', 'EACCES', 'EBUSY'])('retries a read that fails with %s', async (code) => {
    await writeFile(workspaceFile, JSON.stringify(state))
    faults.reads = [code, code]
    expect(await loadApp()).toEqual(state)
    expect(await backups()).toEqual([])
  })

  it('does not retry a missing file', async () => {
    expect(await loadApp()).toBeNull()
    expect(faults.readCount).toBe(1)
  })

  it('backs up a file that stays unreadable', async () => {
    await writeFile(workspaceFile, 'precious')
    faults.reads = alwaysLocked()
    expect(await loadApp()).toBeNull()
    expect(faults.readCount).toBe(6)
    expect(await backups()).toEqual(['precious'])
  })
})

describe('saving after a failed backup', () => {
  beforeEach(async () => {
    await writeFile(workspaceFile, 'precious')
    faults.reads = alwaysLocked()
    faults.copy = 'EBUSY'
    quietLog()
    expect(await loadApp()).toBeNull()
  })

  it('rejects and leaves the original untouched while the backup keeps failing', async () => {
    await expect(saveApp(state)).rejects.toThrow('EBUSY')
    await expect(saveApp(state)).rejects.toThrow('EBUSY')
    expect(await readFile(workspaceFile, 'utf8')).toBe('precious')
  })

  it('backs up then saves once copying works again', async () => {
    await expect(saveApp(state)).rejects.toThrow()
    faults.copy = null
    await saveApp(state)
    await saveApp(state)
    expect(await backups()).toEqual(['precious']) // only the once
    expect(await loadApp()).toEqual(state)
  })

  it('keeps one intact backup when saves overlap', async () => {
    faults.copy = null
    await Promise.all([saveApp(state), saveApp(state)])
    expect(await backups()).toEqual(['precious'])
  })

  it('saves normally once the file is gone', async () => {
    faults.copy = null
    await rm(workspaceFile)
    await saveApp(state)
    expect(await loadApp()).toEqual(state)
    expect(await backups()).toEqual([])
  })
})

describe('saveApp', () => {
  it('creates the folder and round-trips the state', async () => {
    await rm(dir, { recursive: true })
    await saveApp(state)
    expect(await loadApp()).toEqual(state)
  })

  const named = (name: string): AppState => ({ ...state, workspaces: [{ ...state.workspaces[0], name }] })
  // Holds up one save before it can write, so that later calls could overtake it.
  const slow = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50))

  it('leaves the latest of many overlapping saves on disk', async () => {
    faults.mkdir = slow
    await Promise.all(Array.from({ length: 10 }, (_, i) => saveApp(named(String(i)))))
    expect(await loadApp()).toEqual(named('9'))
  })

  it('saves the state as it was when called', async () => {
    faults.mkdir = slow
    const changing = named('at call time')
    const saving = saveApp(changing)
    changing.workspaces[0].name = 'changed later'
    await saving
    expect(await loadApp()).toEqual(named('at call time'))
  })

  it('still runs saves queued behind a failed one', async () => {
    faults.mkdir = () => Promise.reject(fsError('EIO'))
    const failed = saveApp(named('bad'))
    const next = saveApp(named('good'))
    await expect(failed).rejects.toThrow('EIO')
    await next
    expect(await loadApp()).toEqual(named('good'))
  })

  it('rejects when the file cannot be replaced', async () => {
    await mkdir(workspaceFile) // a directory in the way
    await expect(saveApp(state)).rejects.toThrow()
    expect(await readdir(dir)).toEqual(['workspace.json'])
  })
})
