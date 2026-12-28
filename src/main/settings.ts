import { app } from 'electron'
import { existsSync, readFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AppSettings, SearchEngine } from '@shared/types'
import { retryWhileLockedSync, writeFileAtomicSync } from './atomicWrite'
import { cleanSettings, initialSettings } from './settingsDefaults'

// User preferences, kept in memory and mirrored to settings.json. Several of
// these used to be hardcoded constants (search engine, sleep threshold, live-tab
// budget) — they're settings now so behaviour can be tuned without a rebuild.

const filePath = (): string => join(app.getPath('userData'), 'settings.json')

let cache: AppSettings | null = null
const listeners: (() => void)[] = []

export function getSettings(): AppSettings {
  if (cache) return cache
  const profileInUse = existsSync(join(app.getPath('userData'), 'workspace.json'))
  const { settings, save } = initialSettings(readSaved(), profileInUse)
  cache = settings
  if (save) write(settings)
  return settings
}

export function setSettings(next: Partial<AppSettings>): AppSettings {
  cache = cleanSettings({ ...getSettings(), ...next })
  write(cache)
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      console.error('A listener for changed settings failed')
    }
  }
  return cache
}

/** Called after every change, when getSettings() already gives the new ones. */
export function onSettingsChange(listener: () => void): void {
  listeners.push(listener)
}

/** Null only when there is no file: one that cannot be read is not a new install. */
function readSaved(): string | null {
  try {
    // A file locked for a moment would otherwise read as empty, and the next change would then
    // write the defaults over it.
    return retryWhileLockedSync(() => readFileSync(filePath(), 'utf8'))
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : ''
  }
}

function write(settings: AppSettings): void {
  try {
    const target = filePath()
    mkdirSync(dirname(target), { recursive: true })
    writeFileAtomicSync(target, JSON.stringify(settings, null, 2))
  } catch (err) {
    // Best effort: the in-memory value is kept. Only the code is logged, since
    // the settings name sites the user chose.
    console.error(`Could not save the settings: ${(err as NodeJS.ErrnoException).code}`)
  }
}

const SEARCH_URLS: Record<SearchEngine, string> = {
  casement: 'casement://search/?q=',
  google: 'https://www.google.com/search?q=',
  duckduckgo: 'https://duckduckgo.com/?q=',
  bing: 'https://www.bing.com/search?q='
}

export function searchUrlFor(query: string): string {
  return SEARCH_URLS[getSettings().searchEngine] + encodeURIComponent(query)
}
