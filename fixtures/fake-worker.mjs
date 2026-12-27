import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
console.log(JSON.stringify({ type: 'ready' }))
for await (const line of createInterface({ input: process.stdin })) {
  const { id, path, language } = JSON.parse(line)
  console.log(JSON.stringify({ type: 'result', id, text: `${language}:${readFileSync(path).length}` }))
}
