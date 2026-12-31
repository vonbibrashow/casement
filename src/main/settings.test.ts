import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({ folder: '', lockedReads: 0 }))
vi.mock('electron', () => ({ app: { getPath: () => fake.folder } }))

// Another program holds the settings file for the next few reads.
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const readFileSync = (file: string, encoding: 'utf8'): string => {
    if (file.endsWith('settings.json') && fake.lockedReads > 0) {
      fake.lockedReads--
      throw Object.assign(new Error('locked'), { code: 'EBUSY' })
    }
    return real.readFileSync(file, encoding)
  }
  return { ...real, readFileSync }
})

const inProfile = (name: string): string => join(fake.folder, name)

/** The settings module as a new start of the app would load it. */
async function start(): Promise<typeof import('./settings')> {
  vi.resetModules()
  return import('./settings')
}

beforeEach(() => {
  fake.folder = mkdtempSync(join(tmpdir(), 'casement-settings-'))
})
afterEach(() => rmSync(fake.folder, { recursive: true, force: true }))

it('keeps Fanlight for a new install once it has a workspace', async () => {
  expect((await start()).getSettings().searchEngine).toBe('casement')
  writeFileSync(inProfile('workspace.json'), '{}')
  const later = await start()
  expect(later.getSettings()).toMatchObject({ searchEngine: 'casement', newTabUrl: 'casement://search/' })
  expect(later.searchUrlFor('rye & salt')).toBe('casement://search/?q=rye%20%26%20salt')
})

it('keeps Google for an existing user who never opened Settings', async () => {
  writeFileSync(inProfile('workspace.json'), '{}')
  for (let i = 0; i < 2; i++) {
    const { getSettings, searchUrlFor } = await start()
    expect(getSettings()).toMatchObject({ searchEngine: 'google', newTabUrl: 'https://www.google.com' })
    expect(searchUrlFor('rye')).toBe('https://www.google.com/search?q=rye')
  }
})

it('uses Google and leaves the file alone when it holds something else', async () => {
  writeFileSync(inProfile('settings.json'), '{"searchEngine": "bi')
  expect((await start()).getSettings().searchEngine).toBe('google')
  expect(readFileSync(inProfile('settings.json'), 'utf8')).toBe('{"searchEngine": "bi')
})

it('does not take a file it cannot read for a new install', async () => {
  mkdirSync(inProfile('settings.json'))
  expect((await start()).getSettings().searchEngine).toBe('google')
})

it('waits out a short lock at startup, so that a later change loses nothing', async () => {
  writeFileSync(inProfile('settings.json'), '{"searchEngine":"bing","blockedSites":["a.com"]}')
  const { getSettings, setSettings } = await start()
  fake.lockedReads = 2
  setSettings({ blockedSites: [...getSettings().blockedSites, 'b.com'] })
  expect(JSON.parse(readFileSync(inProfile('settings.json'), 'utf8'))).toMatchObject({
    searchEngine: 'bing',
    blockedSites: ['a.com', 'b.com']
  })
})

it('cleans and saves what is set', async () => {
  const { getSettings, setSettings } = await start()
  setSettings({ blockedSites: ['www.A.com', 'a.com'], maxLiveTabs: 0 })
  const expected = { blockedSites: ['a.com'], maxLiveTabs: 1 }
  expect(getSettings()).toMatchObject(expected)
  expect(JSON.parse(readFileSync(inProfile('settings.json'), 'utf8'))).toMatchObject(expected)
})

it('tells of a change once it applies', async () => {
  const { getSettings, onSettingsChange, setSettings } = await start()
  const seen: boolean[] = []
  onSettingsChange(() => seen.push(getSettings().indexPaused))
  setSettings({ indexPaused: true })
  setSettings({ indexPaused: false })
  expect(seen).toEqual([true, false])
})

it('goes on when a listener fails, and logs nothing of the reason', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { onSettingsChange, setSettings } = await start()
  const other = vi.fn()
  onSettingsChange(() => {
    throw new Error('private.test')
  })
  onSettingsChange(other)
  expect(setSettings({ indexPaused: true }).indexPaused).toBe(true)
  expect(other).toHaveBeenCalledOnce()
  expect(logged.mock.calls).toEqual([['A listener for changed settings failed']])
  logged.mockRestore()
})

it('keeps a blocked site with an underscore after a restart', async () => {
  ;(await start()).setSettings({ blockedSites: ['my_blog.example.com'] })
  expect((await start()).getSettings().blockedSites).toEqual(['my_blog.example.com'])
})

it('keeps a change it cannot save, and logs no more than the reason', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  mkdirSync(inProfile('settings.json')) // A folder cannot be replaced by a file.
  const { getSettings, setSettings } = await start()
  setSettings({ blockedSites: ['private.test'] })
  expect(getSettings().blockedSites).toEqual(['private.test'])
  expect(readdirSync(fake.folder)).toEqual(['settings.json'])
  expect(logged.mock.calls).toEqual([[expect.stringMatching(/^Could not save the settings: E[A-Z]+$/)]])
  logged.mockRestore()
})
