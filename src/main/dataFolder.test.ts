import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({ hasSwitch: vi.fn(), setPath: vi.fn() }))
vi.mock('electron', () => ({
  app: { commandLine: { hasSwitch: fake.hasSwitch }, getPath: () => 'appdata', setPath: fake.setPath }
}))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
})

it('keeps the data folder from before the browser was renamed', async () => {
  fake.hasSwitch.mockReturnValue(false)
  await import('./dataFolder')
  expect(fake.setPath).toHaveBeenCalledExactlyOnceWith('userData', join('appdata', 'Casement'))
})

it('leaves a folder chosen on the command line alone', async () => {
  fake.hasSwitch.mockReturnValue(true)
  await import('./dataFolder')
  expect(fake.hasSwitch).toHaveBeenCalledWith('user-data-dir')
  expect(fake.setPath).not.toHaveBeenCalled()
})
