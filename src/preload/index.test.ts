import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { IPC, type WorkspaceApi } from '@shared/ipc'

const fake = vi.hoisted(() => ({
  api: null as unknown,
  renderer: null as unknown as EventEmitter & { invoke(...args: unknown[]): unknown }
}))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  fake.renderer = Object.assign(new EventEmitter(), { invoke: vi.fn(async () => 'reply') })
  return {
    contextBridge: { exposeInMainWorld: (_name: string, api: unknown) => (fake.api = api) },
    ipcRenderer: fake.renderer
  }
})

it('passes on the index status until unsubscribed', async () => {
  await import('./index')
  const { getIndexStatus, onIndexStatus, deleteIndex } = fake.api as WorkspaceApi
  const [first, second] = [vi.fn(), vi.fn()]
  const stop = onIndexStatus(first)
  onIndexStatus(second)
  fake.renderer.emit(IPC.indexStatus, {}, 'one')
  stop()
  fake.renderer.emit(IPC.indexStatus, {}, 'two')
  expect(first.mock.calls).toEqual([['one']])
  expect(second.mock.calls).toEqual([['one'], ['two']])

  await getIndexStatus()
  await deleteIndex()
  expect(vi.mocked(fake.renderer.invoke).mock.calls).toEqual([[IPC.indexGet], [IPC.indexDelete]])
})
