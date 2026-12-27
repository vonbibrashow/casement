/** Sites named in a hosts-format list ("0.0.0.0 example.com"). */
export function parseBlocklist(raw: string): Set<string> {
  const sites = new Set<string>()
  for (const line of raw.split('\n')) {
    // Trimming also takes off the CR that Git may add on Windows.
    const host = /^0\.0\.0\.0\s+(\S+)/.exec(line.trim())?.[1]
    if (host) sites.add(host.toLowerCase().replace(/^www\./, ''))
  }
  return sites
}

/** Whether the host is one of the sites or a subdomain of one. */
export function matchesSite(host: string, sites: Iterable<string>): boolean {
  for (const site of sites) {
    if (host === site || host.endsWith(`.${site}`)) return true
  }
  return false
}
