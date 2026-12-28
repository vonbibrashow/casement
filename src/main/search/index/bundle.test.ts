import { build } from 'esbuild'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

/** Everything outside the app's own code that the entry file brings into its bundle. */
async function importedBy(entry: string): Promise<string[]> {
  const { metafile } = await build({
    entryPoints: [resolve(entry)],
    alias: { '@shared': resolve('src/shared') },
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    external: ['*?raw'],
    metafile: true,
    write: false,
    outdir: 'unused'
  })
  return Object.values(metafile.outputs).flatMap(({ imports }) => imports.map(({ path }) => path))
}

// Electron's modules do not work in the index process.
it('keeps electron out of the index process', async () => {
  const imported = await importedBy('src/main/search/index/process.ts')
  expect(imported).toContain('node:sqlite')
  expect(imported.filter((path) => /^electron\b/.test(path))).toEqual([])
})

// A search there would hold up every window.
it('keeps the database out of the main process', async () => {
  const imported = await importedBy('src/main/index.ts')
  expect(imported).toContain('electron')
  expect(imported.filter((path) => /sqlite/.test(path))).toEqual([])
})
