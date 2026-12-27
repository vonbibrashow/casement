import { app } from 'electron'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AppSettings, SearchEngine } from '@shared/types'
import { cleanSettings, initialSettings } from './settingsDefaults'

// User preferences, kept in memory and mirrored to settings.json. Several of
// these used to be hardcoded constants (search engine, sleep threshold, live-tab
// budget) — they're settings now so behaviour can be tuned without a rebuild.

const filePath = (): string => join(app.getPath('userData'), 'settings.json')

let cache: AppSettings | null = null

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
  return cache
}

/** Null only when there is no file: one that cannot be read is not a new install. */
function readSaved(): string | null {
  try {
    return readFileSync(filePath(), 'utf8')
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : ''
  }
}

function write(settings: AppSettings): void {
  try {
    const target = filePath()
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, JSON.stringify(settings, null, 2), 'utf8')
  } catch {
    /* best effort — keep the in-memory value regardless */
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
