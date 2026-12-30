import { readFile, rename, writeFile } from 'node:fs/promises'

/** Читает UTF-8 файл; отсутствие файла — это пустая строка. */
export async function readText(path) {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return ''
    throw error
  }
}

/** Замена файла через временный файл рядом с ним, чтобы читатель не увидел половину записи. */
export async function writeAtomic(path, text) {
  await writeFile(`${path}.tmp`, text, 'utf8')
  await rename(`${path}.tmp`, path)
}
