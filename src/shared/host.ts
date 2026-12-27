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
  // Domain names do not officially have underscores, but some subdomains do.
  return /^[a-z0-9._-]+$/.test(name) ? name : ''
}

/**
 * The name Stack Exchange's API uses for a site, from that name or the site's
 * address, or '' when there is none. Taken from the API's own list of sites:
 * cooking.stackexchange.com is "cooking", es.stackoverflow.com is
 * "es.stackoverflow", and meta.stackexchange.com is "meta".
 */
export function stackExchangeName(text: string): string {
  const name = siteName(text)
    // The old address of a site's own meta, which the API calls "cooking.meta".
    .replace(/^meta\.(.+)\.stackexchange\.com$/, '$1.meta')
    .replace(/\.stackexchange(\.com)?$|\.com$/, '')
  return /^[a-z0-9.-]+$/.test(name) ? name : ''
}
