import type { IndexPause, SearchEngine } from '@shared/types'

export interface Conditions {
  engine: SearchEngine
  paused: boolean
  onBattery: boolean
  proxied: boolean
}

/** Why no feeds may be visited now; null when they may. */
export function mayIndex({ engine, paused, onBattery, proxied }: Conditions): IndexPause | null {
  if (engine !== 'casement') return 'not-chosen'
  if (paused) return 'paused'
  // The address checks need direct connections, which would go around the proxy.
  if (proxied) return 'proxy'
  if (onBattery) return 'battery'
  return null
}
