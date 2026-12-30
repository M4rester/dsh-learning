import { readFile } from 'node:fs/promises'

// Подменяется только регистрация SDK. Инструменты и файловое хранилище настоящие.
export async function loadTools() {
  const source = (await readFile(new URL('../lib/tools.js', import.meta.url), 'utf8'))
    .replace("'@deepseek-ai/dsh-tools'", "'data:text/javascript,export const defineTool = x => x'")
    .replace("'./store.js'", JSON.stringify(new URL('../lib/store.js', import.meta.url).href))
    .replace("'./migration.js'", JSON.stringify(new URL('../lib/migration.js', import.meta.url).href))
  return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
}
