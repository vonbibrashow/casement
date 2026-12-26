import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '@shared/types'
import { loadApp, saveApp } from './persistence'

// Stands in for the profile folder; a fresh temporary directory per test.
let dir: string
let workspaceFile: string

vi.mock('electron', () => ({ app: { getPath: () => dir } }))
// Real filesystem, but wrapped so one test can make the backup copy fail.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return { ...real, copyFile: vi.fn(real.copyFile) }
})

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'casement-persist-'))
  workspaceFile = join(dir, 'workspace.json')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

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
    vi.mocked(copyFile).mockRejectedValueOnce(new Error('disk full'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await loadApp()).toBeNull()
    expect(logged).toHaveBeenCalled()
    logged.mockRestore()
  })
})

describe('saveApp', () => {
  it('creates the folder and round-trips the state', async () => {
    await rm(dir, { recursive: true })
    await saveApp(state)
    expect(await loadApp()).toEqual(state)
  })

  it('rejects when the file cannot be replaced', async () => {
    await mkdir(workspaceFile) // a directory in the way
    await expect(saveApp(state)).rejects.toThrow()
    expect(await readdir(dir)).toEqual(['workspace.json'])
  })
})
