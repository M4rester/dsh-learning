import { readFile, writeFile } from 'node:fs/promises'
import { locked } from '../lib/lock.js'

const [dir, counter] = process.argv.slice(2)
await locked(dir, async () => {
  const value = Number(await readFile(counter, 'utf8'))
  await new Promise(resolve => setTimeout(resolve, 80))
  await writeFile(counter, String(value + 1))
}, { waitMs: 10_000 })
