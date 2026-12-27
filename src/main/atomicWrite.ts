import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { open, rename as fsRename, rm } from 'node:fs/promises'

// Writing over a file in place truncates it first, so a crash mid-write leaves
// half a document. Writing beside it and renaming over it means the target is
// always either the whole old version or the whole new one.

const RETRIES = 5
const RETRY_DELAY_MS = 50
// What Windows reports while a virus scanner or sync client holds the target.
const LOCKED = new Set(['EPERM', 'EACCES', 'EBUSY'])

const isLocked = (err: unknown): boolean => LOCKED.has((err as NodeJS.ErrnoException).code ?? '')

const queues = new Map<string, Promise<void>>()

/**
 * Replace `target` with `data`; writes to the same target run one at a time, in
 * call order. Async work a write depends on goes in `prepare`: awaiting it before
 * calling this would let a later write overtake.
 */
export function writeFileAtomic(
  target: string,
  data: string,
  rename = fsRename,
  prepare?: () => Promise<void>
): Promise<void> {
  const write = (queues.get(target) ?? Promise.resolve()).then(async () => {
    await prepare?.()
    await replace(target, data, rename)
  })
  // What the next write waits on must not reject, or one failure would fail every later write.
  queues.set(target, write.catch(() => {}))
  return write
}

/** Wait for every write asked for so far. A failed one is its own caller's to report. */
export async function pendingWrites(): Promise<void> {
  await Promise.all(queues.values())
}

/**
 * Like writeFileAtomic, but on disk when it returns. It does not join that
 * function's queue, so do not use both for one target.
 */
export function writeFileAtomicSync(target: string, data: string, rename = renameSync): void {
  const temp = `${target}.${process.pid}.tmp`
  try {
    const file = openSync(temp, 'w')
    try {
      writeFileSync(file, data, 'utf8')
      fsyncSync(file)
    } finally {
      closeSync(file)
    }
    retryWhileLockedSync(() => rename(temp, target))
  } catch (err) {
    try {
      rmSync(temp, { force: true })
    } catch {
      // A failed cleanup must not hide why the write failed.
    }
    throw err
  }
}

async function replace(target: string, data: string, rename: typeof fsRename): Promise<void> {
  // Same folder as the target: a rename across volumes would not be atomic.
  const temp = `${target}.${process.pid}.tmp`
  try {
    const file = await open(temp, 'w')
    try {
      await file.writeFile(data, 'utf8')
      // Without this the rename can reach the disk before the contents do.
      await file.sync()
    } finally {
      await file.close()
    }
    await retryWhileLocked(() => rename(temp, target))
  } catch (err) {
    // Best effort: a failed cleanup must not hide why the write failed.
    await rm(temp, { force: true }).catch(() => {})
    throw err
  }
}

/** Run a file operation, waiting out a brief lock held by another program. */
export async function retryWhileLocked<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation()
    } catch (err) {
      if (attempt >= RETRIES || !isLocked(err)) throw err
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS))
    }
  }
}

/** Like retryWhileLocked, for callers that cannot wait for a promise. */
export function retryWhileLockedSync<T>(operation: () => T): T {
  for (let attempt = 0; ; attempt++) {
    try {
      return operation()
    } catch (err) {
      if (attempt >= RETRIES || !isLocked(err)) throw err
      // The only way to wait without returning to the caller.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_DELAY_MS)
    }
  }
}
