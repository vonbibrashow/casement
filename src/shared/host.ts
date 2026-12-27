// Shared so the renderer names a site exactly as the cleanup in main does.

/** Hostname of a URL, lowercased, without "www."; '' when the URL is unparseable. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** The site in a typed name or pasted address, or '' when there is none. */
export function siteName(text: string): string {
  const name = hostOf(text.includes('://') ? text : `https://${text.trim()}`)
  return /^[a-z0-9.-]+$/.test(name) ? name : ''
}
