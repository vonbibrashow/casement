/**
 * Address handling, kept free of electron imports so it can be tested in plain
 * Node.
 */

/** Chromium net errors that mean "https is not going to work on this host". */
const CONNECTION_ERRORS = [-100, -101, -102, -105, -106, -107, -118, -200, -201, -202]

/**
 * Loopback and private-network hosts. `host` is a hostname without a port, with
 * IPv6 in brackets, as `URL.hostname` gives it.
 */
export function isLocalHost(host: string): boolean {
  if (host === 'localhost' || host === '[::1]') return true
  if (host.endsWith('.localhost') || host.endsWith('.local')) return true
  // All four numbers must be there: a prefix test would claim 10news.com.
  const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!ip) return false
  const octets = ip.slice(1).map(Number)
  if (octets.some((n) => n > 255)) return false
  const [a, b] = octets
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

/**
 * Turn whatever the user typed in a URL bar into a loadable URL: full URLs pass
 * through, bare local addresses get http://, bare domains get https://,
 * everything else becomes a search.
 */
export function normalizeUrl(input: string, searchUrl: (q: string) => string): string {
  const value = input.trim()
  if (!value) return 'about:blank'
  if (/^[a-z]+:\/\//i.test(value) || value.startsWith('about:')) return value
  if (/\s/.test(value)) return searchUrl(value)
  // The host is read as typed: URL parsing would expand "10.5" to 10.0.0.5 and
  // turn a search into a private address.
  const host = /^(\[[^\]]*\]|[^:/?#]*)(:\d+)?(?=$|[/?#])/.exec(value)?.[1]
  // Dev servers and routers are commonly http-only.
  if (host && isLocalHost(host.toLowerCase())) return `http://${value}`
  if (/^\S+\.\S{2,}(\/.*)?$/.test(value)) return `https://${value}`
  return searchUrl(value)
}

/**
 * The http address to try if `url`, which normalizeUrl made of `input`, cannot be
 * reached: null unless the https was our own addition.
 */
export function httpFallbackFor(input: string, url: string): string | null {
  const typed = input.trim()
  return url === `https://${typed}` ? `http://${typed}` : null
}

/** The https form of a public http:// URL, or null to leave it alone. */
export function upgradeToHttps(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' || isLocalHost(parsed.hostname)) return null
  parsed.protocol = 'https:'
  return parsed.href
}

/** Whether a failed load of an upgraded URL should retry over plain http. */
export function shouldFallBack(
  code: number,
  failedUrl: string,
  upgradedUrl: string,
  onCertificateError = true
): boolean {
  if (!CONNECTION_ERRORS.includes(code)) return false
  if (!onCertificateError && code <= -200 && code > -300) return false
  try {
    // Chromium reports the normalised form, which may differ by a slash.
    return new URL(failedUrl).href === new URL(upgradedUrl).href
  } catch {
    return false
  }
}
