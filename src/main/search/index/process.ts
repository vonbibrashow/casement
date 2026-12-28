import { statfsSync } from 'node:fs'
import { dirname } from 'node:path'
import { fetchFeed } from './fetchFeed'
import { Indexer } from './indexer'

// The entry file of the index process. Nothing it imports may import Electron's modules.

const file = process.argv[2]

const indexer = new Indexer({
  file,
  fetch: fetchFeed,
  now: Date.now,
  freeBytes: () => {
    const { bavail, bsize } = statfsSync(dirname(file))
    return bavail * bsize
  },
  send: (message) => process.parentPort.postMessage(message),
  exit: (code) => process.exit(code)
})

process.parentPort.on('message', ({ data }) => indexer.receive(data))
