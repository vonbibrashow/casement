import dns, { type LookupAddress, type LookupOptions } from 'node:dns'
import { once } from 'node:events'
import { createServer, type RequestListener, type Server } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import os, { type NetworkInterfaceInfo } from 'node:os'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchFeed, isPublicAddress, type FetchOptions } from './fetchFeed'

const REFUSED = { kind: 'failed', network: false }
const NO_REPLY = { kind: 'failed', network: true }

const servers: Server[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  // Only ends once every connection has, so a socket left open fails the test.
  await Promise.all(servers.splice(0).map((server) => once(server.close(), 'close')))
})

async function serve(handler: RequestListener = (_request, response) => response.end('<rss/>')) {
  const requests: { path: string; headers: Record<string, unknown> }[] = []
  const sockets: Socket[] = []
  const server = createServer((request, response) => {
    requests.push({ path: request.url!, headers: request.headers })
    handler(request, response)
  })
  server.on('connection', (socket) => sockets.push(socket))
  servers.push(server)
  await once(server.listen(0, '127.0.0.1'), 'listening')
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}/`, port, requests, sockets }
}

const get = (url: string, options: FetchOptions = {}) =>
  fetchFeed(url, { allowAddress: () => true, ...options })

/** Makes every name lead to these addresses. */
const namesLeadTo = (...addresses: string[]) => {
  const found: LookupAddress[] = addresses.map((address) => ({ address, family: 4 }))
  const lookup = (_host: string, options: LookupOptions, done: (...results: unknown[]) => void) =>
    // Later, as in real life, where an error thrown by `done` has nobody to catch it.
    setImmediate(() =>
      options.all ? done(null, found) : done(null, found[0].address, found[0].family)
    )
  vi.spyOn(dns, 'lookup').mockImplementation(lookup as never)
}

const onNetworks = (...cidrs: string[]) =>
  vi.spyOn(os, 'networkInterfaces').mockReturnValue({
    'Wi-Fi': cidrs.map((cidr) => ({ address: cidr.split('/')[0], cidr }) as NetworkInterfaceInfo)
  })

const lookupFails = (code: string) => {
  const lookup = (_host: string, _options: LookupOptions, done: (error: Error) => void) =>
    done(Object.assign(new Error(code), { code }))
  vi.spyOn(dns, 'lookup').mockImplementation(lookup as never)
}

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '192.0.0.1',
    '192.0.2.1',
    '192.88.99.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fe80::1%eth0',
    'fc00::1',
    'fec0::1',
    'ff02::1',
    '::ffff:192.168.1.1',
    '::ffff:c0a8:101',
    '::192.168.1.1',
    '64:ff9b::c0a8:101',
    '64:ff9b::7f00:1',
    '64:ff9b::a9fe:a9fe',
    '64:ff9b::1:808:808',
    '64:ff9b:1::c0a8:101',
    '2001::1',
    '2001:db8::1',
    '2002:c0a8:101::1',
    '3fff::1',
    '2606:4700::1111%1',
    '',
    'localhost',
    '2130706433',
    '127.1'
  ])('refuses %s', (ip) => expect(isPublicAddress(ip)).toBe(false))

  it.each([
    '93.184.215.14',
    '172.32.0.1',
    '100.128.0.1',
    '2606:4700::1111',
    '2a00:1450::1',
    '64:ff9b::808:808'
  ])('allows %s', (ip) => expect(isPublicAddress(ip)).toBe(true))

  // Home devices often have worldwide IPv6 addresses, the router's usually ending in ::1.
  it("refuses addresses on this computer's own networks, even worldwide ones", () => {
    onNetworks('2a00:1:2:3::77/64', '93.184.215.14/24')
    expect(isPublicAddress('2a00:1:2:3::1')).toBe(false)
    expect(isPublicAddress('2a00:1:2:4::1')).toBe(true)
    expect(isPublicAddress('93.184.215.1')).toBe(false)
    expect(isPublicAddress('93.184.216.1')).toBe(true)
    // The same two through NAT64.
    expect(isPublicAddress('64:ff9b::5db8:d701')).toBe(false)
    expect(isPublicAddress('64:ff9b::5db8:d801')).toBe(true)
    onNetworks('64:ff9b::808:101/120')
    expect(isPublicAddress('64:ff9b::808:102')).toBe(false)
  })
})

describe('the local network', () => {
  it.each(['localhost', '127.0.0.1', '[::1]', '2130706433', '[::ffff:127.0.0.1]'])(
    'is not reached through %s',
    async (host) => {
      const { port, sockets } = await serve()
      expect(await fetchFeed(`http://${host}:${port}/`)).toEqual(REFUSED)
      expect(await fetchFeed(`https://${host}:${port}/`)).toEqual(REFUSED)
      expect(sockets).toHaveLength(0)
    }
  )

  it('is not reached through a name with one local address among public ones', async () => {
    const { port, sockets } = await serve()
    namesLeadTo('127.0.0.1', '93.184.215.14')
    expect(await fetchFeed(`http://blog.example:${port}/`)).toEqual(REFUSED)
    namesLeadTo('93.184.215.14', '127.0.0.1')
    expect(await fetchFeed(`http://blog.example:${port}/`)).toEqual(REFUSED)
    expect(sockets).toHaveLength(0)
  })

  it('is looked up once a visit, and names with over 32 addresses are refused', async () => {
    const { port, sockets } = await serve()
    const url = `http://blog.example:${port}/`
    const networks = onNetworks('192.168.1.5/24')
    namesLeadTo(...Array(31).fill('93.184.215.14'), '127.0.0.1')
    expect(await fetchFeed(url)).toEqual(REFUSED)
    expect(networks).toHaveBeenCalledTimes(1)
    expect(sockets).toHaveLength(0)
    namesLeadTo(...Array(32).fill('127.0.0.1'))
    expect(await get(url)).toMatchObject({ kind: 'ok' })
    namesLeadTo(...Array(33).fill('127.0.0.1'))
    expect(await get(url)).toEqual(REFUSED)
    expect(sockets).toHaveLength(1)
  })

  it('is not reached when the check itself fails, or a name has no address', async () => {
    const { port, sockets } = await serve()
    const url = `http://blog.example:${port}/`
    const fails = () => {
      throw Object.assign(new Error('broken'), { code: 'ECONNRESET' })
    }
    namesLeadTo('127.0.0.1')
    expect(await get(url, { allowAddress: fails, timeLimitMs: 300 })).toEqual(REFUSED)
    namesLeadTo()
    expect(await get(url, { timeLimitMs: 300 })).toEqual(REFUSED)
    expect(sockets).toHaveLength(0)
  })

  it.each(['127.0.0.1', 'localhost'])('is not reached by a redirect to %s', async (host) => {
    const { url, port, requests, sockets } = await serve((_request, response) =>
      response.writeHead(302, { location: `http://${host}:${port}/private` }).end()
    )
    // The first address stands for a public one, and the next is refused.
    const allowAddress = vi.fn(() => false).mockReturnValueOnce(true)
    expect(await fetchFeed(url, { allowAddress })).toEqual(REFUSED)
    expect(requests.map(({ path }) => path)).toEqual(['/'])
    expect(sockets).toHaveLength(1)
  })

  it('is checked for on every visit, as no connection is used twice', async () => {
    const { port, sockets } = await serve()
    namesLeadTo('127.0.0.1')
    const url = `http://blog.example:${port}/`
    expect(await get(url)).toMatchObject({ kind: 'ok' })
    expect(await get(url)).toMatchObject({ kind: 'ok' })
    expect(sockets).toHaveLength(2)
    expect(await fetchFeed(url)).toEqual(REFUSED)
    expect(sockets).toHaveLength(2)
  })
})

describe('redirects', () => {
  /** /5 leads to /4 and so on, down to /0. */
  const countdown: RequestListener = (request, response) => {
    const left = Number(request.url!.slice(1))
    if (left) response.writeHead(301, { location: `${left - 1}` }).end('moved')
    else response.end('here')
  }

  it('are followed five times, relative ones included', async () => {
    const { url } = await serve(countdown)
    const result = await get(`${url}5`)
    expect(result).toMatchObject({ kind: 'ok', finalUrl: `${url}0` })
  })

  it('are not followed a sixth time', async () => {
    const { url, requests } = await serve(countdown)
    expect(await get(`${url}6`)).toEqual(REFUSED)
    expect(requests).toHaveLength(6)
  })

  it.each(['file:///C:/Windows/win.ini', 'ftp://example.com/', 'http://', undefined])(
    'to %s fail',
    async (location) => {
      const { url } = await serve((_request, response) =>
        response.writeHead(302, location ? { location } : {}).end()
      )
      expect(await get(url)).toEqual(REFUSED)
    }
  )
})

describe('a reply', () => {
  it('comes back with what is needed to read it and to ask again', async () => {
    const headers = {
      'content-type': 'application/rss+xml; charset=utf-8',
      etag: '"abc"',
      'last-modified': 'Mon, 01 Jun 2026 00:00:00 GMT'
    }
    const { url } = await serve((_request, response) =>
      response.writeHead(200, headers).end('<rss/>')
    )
    expect(await get(url)).toEqual({
      kind: 'ok',
      body: Buffer.from('<rss/>'),
      contentType: 'application/rss+xml; charset=utf-8',
      etag: '"abc"',
      lastModified: 'Mon, 01 Jun 2026 00:00:00 GMT',
      finalUrl: url
    })
  })

  it('may leave out its type, ETag and date', async () => {
    const { url } = await serve()
    expect(await get(url)).toMatchObject({ contentType: '', etag: null, lastModified: null })
  })

  it.each([
    ['gzip', gzipSync],
    ['br', brotliCompressSync]
  ])('is unpacked from %s, up to the size limit', async (encoding, pack) => {
    const text = 'a'.repeat(100_000)
    const packed = pack(text)
    expect(packed.length).toBeLessThan(1000)
    const { url, requests } = await serve((_request, response) =>
      response.writeHead(200, { 'content-encoding': encoding }).end(packed)
    )
    const result = await get(url, { maxBytes: 100_000 })
    expect(result.kind === 'ok' && result.body.toString()).toBe(text)
    expect(requests[0].headers['accept-encoding']).toContain(encoding)
    expect(await get(url, { maxBytes: 99_999 })).toEqual(REFUSED)
  })

  it('fails when it is over 5 MB', async () => {
    const { url } = await serve((_request, response) =>
      response.end(Buffer.alloc(5 * 1024 * 1024 + 1))
    )
    expect(await get(url)).toEqual(REFUSED)
  })

  it.each(['gzip', 'compress'])('fails when it cannot be unpacked as %s', async (encoding) => {
    const { url } = await serve((_request, response) =>
      response.writeHead(200, { 'content-encoding': encoding }).end('plain')
    )
    expect(await get(url)).toEqual(REFUSED)
  })

  it('fails when it is an error page, which is not downloaded', async () => {
    const { url, sockets } = await serve((_request, response) => {
      response.writeHead(404).write('Not found')
    })
    expect(await get(url)).toEqual(REFUSED)
    await vi.waitFor(() => expect(sockets[0].destroyed).toBe(true))
  })

  it('fails when it breaks off', async () => {
    const { url } = await serve((_request, response) => {
      response.writeHead(200, { 'content-length': '100' }).write('half')
      setTimeout(() => response.destroy(), 20)
    })
    expect(await get(url)).toEqual(REFUSED)
  })

  it('fails when it switches to another protocol', async () => {
    const { url } = await serve((request) => {
      request.socket.write('HTTP/1.1 101 Switching\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n')
    })
    expect(await get(url)).toEqual(REFUSED)
  })

  it('fails when it stalls halfway, and its connection is closed', async () => {
    const { url, sockets } = await serve((_request, response) => {
      response.writeHead(200, { 'content-length': '100' }).write('half')
    })
    expect(await get(url, { timeLimitMs: 300 })).toEqual(REFUSED)
    await vi.waitFor(() => expect(sockets[0].destroyed).toBe(true))
  })
})

describe('a reply that does not say how long it is', () => {
  const start = 'HTTP/1.1 200 OK\r\nETag: "abc"\r\n\r\n<rss><item/>'

  it('is complete when the site closes the connection', async () => {
    const { url } = await serve((request) => request.socket.end(`${start}</rss>`))
    const result = await get(url)
    expect(result.kind === 'ok' && result.body.toString()).toBe('<rss><item/></rss>')
  })

  it('fails when it stalls or trickles past the time limit', async () => {
    const stalled = await serve((request) => request.socket.write(start))
    expect(await get(stalled.url, { timeLimitMs: 300 })).toEqual(REFUSED)
    const slow = await serve(({ socket }) => {
      socket.write(start)
      const timer = setInterval(() => socket.write('.'), 20)
      socket.on('error', () => {}).on('close', () => clearInterval(timer))
    })
    expect(await get(slow.url, { timeLimitMs: 300 })).toEqual(REFUSED)
  })

  it('fails when the connection is reset', async () => {
    const { url } = await serve(({ socket }) => {
      socket.write(start)
      setTimeout(() => socket.resetAndDestroy(), 50)
    })
    expect(await get(url)).toEqual(REFUSED)
  })
})

describe('a request', () => {
  it('names Fanlight and carries no cookie, also after a reply that set one', async () => {
    const { url, requests } = await serve((request, response) => {
      response.setHeader('set-cookie', 'id=1; Path=/')
      if (request.url === '/') response.writeHead(302, { location: '/feed' })
      response.end()
    })
    await get(url)
    await get(url)
    expect(requests).toHaveLength(4)
    for (const { headers } of requests) {
      expect(headers['user-agent']).toBe('Fanlight')
      expect(headers).not.toHaveProperty('cookie')
    }
  })

  it('asks only for changes when an earlier reply is known', async () => {
    const { url, requests } = await serve((request, response) => {
      const known = request.headers['if-none-match'] ?? request.headers['if-modified-since']
      response.writeHead(known ? 304 : 200).end()
    })
    const lastModified = 'Mon, 01 Jun 2026 00:00:00 GMT'
    expect(await get(url, { etag: '"abc"', lastModified })).toEqual({ kind: 'unchanged' })
    expect(requests[0].headers).toMatchObject({
      'if-none-match': '"abc"',
      'if-modified-since': lastModified
    })
    expect(await get(url, { etag: null, lastModified: null })).toMatchObject({ kind: 'ok' })
  })
})

describe('a site that asks for a pause', () => {
  const pause = async (status: number, retryAfter?: string) => {
    const { url } = await serve((_request, response) =>
      response.writeHead(status, retryAfter ? { 'retry-after': retryAfter } : {}).end()
    )
    return get(url)
  }

  it.each([429, 503])('is heard when it answers %s', async (status) => {
    expect(await pause(status)).toEqual({ kind: 'slow-down', retryAfterMs: null })
    expect(await pause(status, 'soon')).toEqual({ kind: 'slow-down', retryAfterMs: null })
    expect(await pause(status, '120')).toEqual({ kind: 'slow-down', retryAfterMs: 120_000 })
  })

  it('is held to 30 days', async () => {
    const longest = { kind: 'slow-down', retryAfterMs: 30 * 24 * 60 * 60 * 1000 }
    expect(await pause(429, '9'.repeat(400))).toEqual(longest)
    expect(await pause(429, 'Fri, 31 Dec 9999 00:00:00 GMT')).toEqual(longest)
  })

  it('may name a date', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 29, 12, 0, 0))
    expect(await pause(429, 'Tue, 29 Dec 2026 12:01:00 GMT')).toEqual({
      kind: 'slow-down',
      retryAfterMs: 60_000
    })
    expect(await pause(429, 'Tue, 29 Dec 2026 11:00:00 GMT')).toEqual({
      kind: 'slow-down',
      retryAfterMs: 0
    })
  })
})

describe('no reply at all', () => {
  it.each(['ENOTFOUND', 'EAI_AGAIN'])('is told apart when the name gives %s', async (code) => {
    lookupFails(code)
    expect(await get('http://blog.example/')).toEqual(NO_REPLY)
  })

  it('is told apart when nothing listens there', async () => {
    const { url } = await serve()
    await once(servers.pop()!.close(), 'close')
    expect(await get(url)).toEqual(NO_REPLY)
  })

  it('is told apart when the connection is dropped', async () => {
    const { url } = await serve((request) => request.socket.destroy())
    expect(await get(url)).toEqual(NO_REPLY)
  })

  it('is told apart when time runs out, also while the name is looked up', async () => {
    const { url, sockets } = await serve(() => {})
    expect(await get(url, { timeLimitMs: 200 })).toEqual(NO_REPLY)
    await vi.waitFor(() => expect(sockets[0].destroyed).toBe(true))
    vi.spyOn(dns, 'lookup').mockImplementation((() => {}) as never)
    expect(await get('http://blog.example/', { timeLimitMs: 50 })).toEqual(NO_REPLY)
  })

  it('is not claimed once a redirect was answered', async () => {
    const { url } = await serve((_request, response) =>
      response.writeHead(302, { location: 'http://gone.example/' }).end()
    )
    lookupFails('ENOTFOUND')
    expect(await get(url)).toEqual(REFUSED)
  })

  it('is not claimed when the site answers with something other than HTTPS', async () => {
    const { url } = await serve()
    expect(await get(url.replace('http:', 'https:'))).toEqual(REFUSED)
  })

  it.each(['not an address', 'file:///C:/feed.xml'])('is not claimed for %s', async (url) => {
    expect(await get(url)).toEqual(REFUSED)
  })
})
