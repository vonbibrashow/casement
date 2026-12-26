import { mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeFileAtomic } from './atomicWrite'

let dir: string
let target: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'casement-atomic-'))
  target = join(dir, 'data.json')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const fail = (code: string) => async (): Promise<never> => {
  throw Object.assign(new Error(code), { code })
}

describe('writeFileAtomic', () => {
  it('keeps the old file when the write fails', async () => {
    await writeFileAtomic(target, 'old')
    await expect(writeFileAtomic(target, 'new', fail('EIO'))).rejects.toThrow('EIO')
    expect(await readFile(target, 'utf8')).toBe('old')
    expect(await readdir(dir)).toEqual([basename(target)]) // no leftovers
  })

  it('retries while the file is locked', async () => {
    let n = 0
    await writeFileAtomic(target, 'x', async (a, b) => {
      if (++n < 3) await fail('EPERM')()
      return rename(a, b)
    })
    expect(await readFile(target, 'utf8')).toBe('x')
  })

  it('gives up after five retries', async () => {
    let n = 0
    const locked = async (): Promise<never> => {
      n++
      return fail('EBUSY')()
    }
    await expect(writeFileAtomic(target, 'x', locked)).rejects.toThrow('EBUSY')
    expect(n).toBe(6)
    expect(await readdir(dir)).toEqual([])
  })

  it('last of many overlapping writes wins', async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => writeFileAtomic(target, String(i))))
    expect(await readFile(target, 'utf8')).toBe('19')
  })

  it('still runs writes queued behind a failed one', async () => {
    const failed = writeFileAtomic(target, 'bad', fail('EIO'))
    const next = writeFileAtomic(target, 'good')
    await expect(failed).rejects.toThrow('EIO')
    await next
    expect(await readFile(target, 'utf8')).toBe('good')
  })
})
