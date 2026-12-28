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

// Private, local, multicast and other ranges that no web site is served from.
const NOT_PUBLIC_V4 = blockList(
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
)

// All worldwide IPv6 addresses are in here, so everything else is refused, including
// the forms that hold an IPv4 address.
const WORLDWIDE_V6 = blockList('2000::/3')
// Tunnels, which can also lead to an IPv4 address, and addresses for documentation.
const NOT_PUBLIC_V6 = blockList('2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20')

// Devices at home usually have worldwide IPv6 addresses, so the ranges above miss them.
function onOwnNetwork(ip: string, family: 'ipv4' | 'ipv6'): boolean {
  const networks = Object.values(os.networkInterfaces()).flatMap((list) => list ?? [])
  return blockList(...networks.flatMap(({ cidr }) => cidr ?? [])).check(ip, family)
}

export function isPublicAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return !NOT_PUBLIC_V4.check(ip, 'ipv4') && !onOwnNetwork(ip, 'ipv4')
  // An address with a zone, such as fe80::1%eth0, only means something on a local network.
  if (!net.isIPv6(ip) || ip.includes('%')) return false
  return (
    WORLDWIDE_V6.check(ip, 'ipv6') && !NOT_PUBLIC_V6.check(ip, 'ipv6') && !onOwnNetwork(ip, 'ipv6')
  )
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
      const ips = typeof found === 'string' ? [found] : found.map(({ address }) => address)
      done(ips.every(allow) ? null : new Error('address refused'), found, family)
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

async function read(response: IncomingMessage, maxBytes: number): Promise<Buffer> {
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
  return Buffer.concat(chunks)
}

function retryAfterMs(value: string | undefined): number | null {
  if (!value) return null
  if (/^\d+$/.test(value)) return Number(value) * 1000
  const date = Date.parse(value)
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now())
}

export async function fetchFeed(address: string, options: FetchOptions = {}): Promise<FetchResult> {
  const { etag, lastModified, maxBytes = MAX_BYTES, timeLimitMs = TIME_LIMIT_MS } = options
  const allow = options.allowAddress ?? isPublicAddress
  const signal = AbortSignal.timeout(timeLimitMs)
  const headers: OutgoingHttpHeaders = { 'User-Agent': 'Casement', 'Accept-Encoding': 'gzip, br' }
  if (etag) headers['If-None-Match'] = etag
  if (lastModified) headers['If-Modified-Since'] = lastModified

  let answered = false
  try {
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
          body: await read(response, maxBytes),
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
