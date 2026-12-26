// Shared so the renderer names a site exactly as the cleanup in main does.

/** Hostname of a URL, lowercased, without "www."; '' when the URL is unparseable. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
}
