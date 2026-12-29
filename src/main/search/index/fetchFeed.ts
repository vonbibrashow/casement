import dns from 'node:dns'
import http, { type IncomingMessage, type OutgoingHttpHeaders } from 'node:http'
import https from 'node:https'
import net, { type LookupFunction } from 'node:net'
import os from 'node:os'
import { PassThrough } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createBrotliDecompress, createGunzip } from 'node:zlib'

export type FetchResult =
  | {
      kind: 'ok'
      body: Buffer
      contentType: string
      etag: string | null
      lastModified: string | null
      /** The address after redirects. Relative links in the feed start from here. */
      finalUrl: string
    }
  | { kind: 'unchanged' }
  /** The site answered 429 or 503. */
  | { kind: 'slow-down'; retryAfterMs: number | null }
  /** `network`: nothing answered at all, so the fault may be this computer's connection. */
  | { kind: 'failed'; network: boolean }

export interface FetchOptions {
  etag?: string | null
  lastModified?: string | null
  /** Counted after decompression. */
  maxBytes?: number
  /** For everything together: finding the address, redirects and the download. */
  timeLimitMs?: number
  allowAddress?: (ip: string) => boolean
}

const MAX_BYTES = 5 * 1024 * 1024
const TIME_LIMIT_MS = 12_000
const MAX_REDIRECTS = 5
// Real sites have a few. Checking thousands would only hold the program up.
const MAX_ADDRESSES = 32
const LONGEST_PAUSE_MS = 30 * 24 * 60 * 60 * 1000
const REDIRECTS = new Set([301, 302, 303, 307, 308])
const NO_CONNECTION = new Set([
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTDOWN',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT'
])

function blockList(...subnets: string[]): net.BlockList {
  const list = new net.BlockList()
  for (const subnet of subnets) {
    const [address, prefix] = subnet.split('/')
    list.addSubnet(address, Number(prefix), net.isIPv6(address) ? 'ipv6' : 'ipv4')
  }
  return list
}

/** Networks that have only IPv6 reach IPv4 sites through this prefix (NAT64). */
function throughNat64(subnetV4: string): string {
  const [address, prefix] = subnetV4.split('/')
  return `64:ff9b::${address}/${96 + Number(prefix)}`
}

// Private, local, multicast and other ranges that no web site is served from.
const NOT_PUBLIC_V4 = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4'
]
// Tunnels, which can also lead to an IPv4 address, and addresses for documentation.
const NOT_PUBLIC_V6 = ['2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20']
const NOT_PUBLIC = blockList(...NOT_PUBLIC_V4, ...NOT_PUBLIC_V4.map(throughNat64), ...NOT_PUBLIC_V6)

// All worldwide IPv6 addresses are in here, so everything else is refused, including
// the other forms that hold an IPv4 address.
const WORLDWIDE_V6 = blockList('2000::/3', '64:ff9b::/96')

/** Reads this computer's networks once, as that takes some milliseconds. */
export function publicAddressCheck(): (ip: string) => boolean {
  // Devices at home usually have worldwide IPv6 addresses, so the ranges above miss them.
  const own = Object.values(os.networkInterfaces())
    .flatMap((list) => list ?? [])
    .flatMap(({ cidr }) => cidr ?? [])
  const ownV4 = own.filter((cidr) => !cidr.includes(':'))
  const ownNetworks = blockList(...own, ...ownV4.map(throughNat64))

  return (ip) => {
    // An address with a zone, such as fe80::1%eth0, only means something on a local network.
    if (!net.isIP(ip) || ip.includes('%')) return false
    const family = net.isIPv4(ip) ? 'ipv4' : 'ipv6'
    if (family === 'ipv6' && !WORLDWIDE_V6.check(ip, family)) return false
    return !NOT_PUBLIC.check(ip, family) && !ownNetworks.check(ip, family)
  }
}

export function isPublicAddress(ip: string): boolean {
  return publicAddressCheck()(ip)
}

/** Sends one request. Settles once the reply's headers are in; `signal` ends the body too. */
function send(
  url: URL,
  headers: OutgoingHttpHeaders,
  allow: (ip: string) => boolean,
  signal: AbortSignal
): Promise<IncomingMessage> {
  // Node connects to the very addresses this hands over, so a name cannot lead to a
  // public address when checked and to a local one when connecting.
  const lookup: LookupFunction = (host, options, done) =>
    dns.lookup(host, options, (error, found, family) => {
      if (error) return done(error, found, family)
      let allowed = false
      try {
        const ips = typeof found === 'string' ? [found] : found.map(({ address }) => address)
        allowed = ips.length > 0 && ips.length <= MAX_ADDRESSES && ips.every(allow)
      } catch {
        // Nothing would catch an error thrown from here, and it would end the process.
      }
      done(allowed ? null : new Error('address refused'), found, family)
    })

  return new Promise((resolve, reject) => {
    // Node does not call lookup for a host that is already an address.
    const host = url.hostname.replace(/^\[|\]$/g, '')
    if (net.isIP(host) && !allow(host)) throw new Error('address refused')
    const { request } = url.protocol === 'https:' ? https : http
    // Without an agent every request makes its own connection, and so its own check.
    request(url, { agent: false, headers, lookup, signal })
      .on('response', resolve)
      .on('error', reject)
      // Some endings, such as an unwanted switch of protocol, give no error.
      .on('close', () => reject(new Error('closed without a reply')))
      .end()
  })
}

async function read(
  response: IncomingMessage,
  maxBytes: number,
  signal: AbortSignal
): Promise<Buffer> {
  const { socket } = response
  const encoding = (response.headers['content-encoding'] ?? '').trim().toLowerCase()
  const unpack =
    encoding === 'gzip' || encoding === 'x-gzip'
      ? createGunzip()
      : encoding === 'br'
        ? createBrotliDecompress()
        : encoding === '' || encoding === 'identity'
          ? new PassThrough()
          : null
  if (!unpack) throw new Error('unknown encoding')

  const chunks: Buffer[] = []
  let size = 0
  await pipeline(response, unpack, async (unpacked: AsyncIterable<Buffer>) => {
    for await (const chunk of unpacked) {
      size += chunk.length
      if (size > maxBytes) throw new Error('too large')
      chunks.push(chunk)
    }
  })
  // A reply that gave no length counts as finished however its connection ended.
  signal.throwIfAborted()
  if (socket.errored) throw socket.errored
  return Buffer.concat(chunks)
}

function retryAfterMs(value: string | undefined): number | null {
  if (!value) return null
  const wait = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isNaN(wait) ? null : Math.min(Math.max(0, wait), LONGEST_PAUSE_MS)
}

export async function fetchFeed(address: string, options: FetchOptions = {}): Promise<FetchResult> {
  const { etag, lastModified, maxBytes = MAX_BYTES, timeLimitMs = TIME_LIMIT_MS } = options
  const signal = AbortSignal.timeout(timeLimitMs)
  const headers: OutgoingHttpHeaders = { 'User-Agent': 'Casement', 'Accept-Encoding': 'gzip, br' }
  if (etag) headers['If-None-Match'] = etag
  if (lastModified) headers['If-Modified-Since'] = lastModified

  let answered = false
  try {
    const allow = options.allowAddress ?? publicAddressCheck()
    let url = new URL(address)
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      // Node refuses any protocol but http: and https: here.
      const response = await send(url, headers, allow, signal)
      answered = true
      try {
        const { statusCode: status = 0, headers: reply } = response
        if (status === 304) return { kind: 'unchanged' }
        if (status === 429 || status === 503) {
          return { kind: 'slow-down', retryAfterMs: retryAfterMs(reply['retry-after']) }
        }
        if (REDIRECTS.has(status) && reply.location) {
          url = new URL(reply.location, url)
          continue
        }
        if (status !== 200) break
        return {
          kind: 'ok',
          body: await read(response, maxBytes, signal),
          contentType: reply['content-type'] ?? '',
          etag: reply.etag ?? null,
          lastModified: reply['last-modified'] ?? null,
          finalUrl: url.href
        }
      } finally {
        // Closes the connection, also when the body was not wanted.
        response.destroy()
      }
    }
    return { kind: 'failed', network: false }
  } catch (error) {
    // Only the kind of fault is passed on: error messages can hold addresses.
    const { code } = error as NodeJS.ErrnoException
    const noConnection = signal.aborted || NO_CONNECTION.has(code ?? '')
    return { kind: 'failed', network: !answered && noConnection }
  }
}
