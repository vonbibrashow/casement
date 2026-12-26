// Everything a guest sends is untrusted, and a throw in the main process takes
// the whole app down, so these parsers answer null instead.

/**
 * Parse a request line's address. The base is fixed: only the path and query
 * matter, and the Host header is whatever the caller cares to send.
 */
export function parseRequestUrl(raw: string | undefined): URL | null {
  try {
    return new URL(raw ?? '/', 'http://localhost')
  } catch {
    return null
  }
}

/** A guest message, or null unless it is a plain JSON object. */
export function parseGuestMessage(raw: string): Record<string, unknown> | null {
  try {
    const msg: unknown = JSON.parse(raw)
    return typeof msg === 'object' && msg !== null && !Array.isArray(msg) ? (msg as Record<string, unknown>) : null
  } catch {
    return null
  }
}
