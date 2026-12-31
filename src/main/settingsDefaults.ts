import { siteName, stackExchangeName } from '@shared/host'
import { DEFAULT_URL, INDEX_SPEEDS, MAX_STACK_EXCHANGE_SITES, SEARCH_HOME, type AppSettings } from '@shared/types'

// What the settings are before the user changes any, and which values are allowed.

// Google, because these also fill in for a file without a choice in it: someone
// already using the browser must not have their search changed by an update.
const DEFAULT_SETTINGS: AppSettings = {
  newTabUrl: DEFAULT_URL,
  searchEngine: 'google',
  searchHackerNews: true,
  searchStackExchange: true,
  stackExchangeSites: ['stackoverflow', 'superuser', 'cooking'],
  boostedSites: [],
  blockedSites: [],
  indexSpeed: 2000,
  indexPaused: false,
  autoHideChrome: false,
  autoHideToolbar: false,
  toolbarPinned: false,
  workspaceSwitcher: 'rail',
  autoHideRail: false,
  railPinned: false,
  // Secure by default: a site has to be granted these, not merely ask.
  blockTrackers: true,
  httpsUpgrade: true,
  // Ask rather than decide for the user: a blanket block means no video calls,
  // a blanket allow is what we were trying to get away from.
  cameraMicPolicy: 'ask',
  locationPolicy: 'ask',
  notificationsPolicy: 'ask',
  historyEnabled: true,
  historyRetentionDays: 90,
  sleepAfterMinutes: 5,
  maxLiveTabs: 16
}

/**
 * The settings to start with. `raw` is what settings.json holds: null when there
 * is no such file, '' when it could not be read. `save` asks for them to be
 * written at once: by the next start a new install has a profile in use too, and
 * would otherwise be taken for an existing one.
 */
export function initialSettings(
  raw: string | null,
  profileInUse: boolean
): { settings: AppSettings; save: boolean } {
  const defaults = structuredClone(DEFAULT_SETTINGS)
  if (raw === null) {
    if (!profileInUse) {
      defaults.searchEngine = 'casement'
      defaults.newTabUrl = SEARCH_HOME
    }
    return { settings: defaults, save: true }
  }
  const saved = parseObject(raw)
  return { settings: saved ? withSaved(defaults, saved) : defaults, save: false }
}

function parseObject(raw: string): Partial<AppSettings> | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function withSaved(defaults: AppSettings, saved: Partial<AppSettings>): AppSettings {
  const settings = { ...defaults, ...saved }
  for (const key of ['searchHackerNews', 'searchStackExchange', 'indexPaused'] as const) {
    if (typeof settings[key] !== 'boolean') settings[key] = defaults[key]
  }
  if (!INDEX_SPEEDS.includes(settings.indexSpeed)) settings.indexSpeed = defaults.indexSpeed
  for (const key of ['stackExchangeSites', 'boostedSites', 'blockedSites'] as const) {
    if (!Array.isArray(settings[key])) settings[key] = defaults[key]
  }
  return withCleanSites(settings)
}

export function cleanSettings(next: AppSettings): AppSettings {
  return {
    ...withCleanSites(next),
    // A zero or negative budget would sleep every tab the moment it opened.
    sleepAfterMinutes: Math.max(1, Math.round(next.sleepAfterMinutes)),
    maxLiveTabs: Math.max(1, Math.round(next.maxLiveTabs)),
    historyRetentionDays: Math.max(0, Math.round(next.historyRetentionDays))
  }
}

const withCleanSites = (settings: AppSettings): AppSettings => ({
  ...settings,
  stackExchangeSites: cleanSites(settings.stackExchangeSites, stackExchangeName).slice(0, MAX_STACK_EXCHANGE_SITES),
  boostedSites: cleanSites(settings.boostedSites),
  blockedSites: cleanSites(settings.blockedSites)
})

// Entries from a file edited by hand need not be text.
const cleanSites = (sites: unknown[], nameOf = siteName): string[] => [
  ...new Set(sites.map((site) => (typeof site === 'string' ? nameOf(site) : '')).filter(Boolean))
]
