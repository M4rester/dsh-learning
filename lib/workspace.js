/** Нормализация рабочей папки для сопоставления сессий, dashboard и SSE. */
import { basename, isAbsolute, resolve } from 'node:path'

/** Абсолютный путь без завершающего разделителя; на Windows регистр не различается. */
export function normalizeCwd(value) {
  if (typeof value !== 'string' || value.trim() === '') return ''
  const resolved = resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function isValidCwd(value) {
  return typeof value === 'string' && value.trim() !== '' && isAbsolute(value)
}

export function workspaceLabel(cwd) {
  const trimmed = String(cwd).replace(/[\\/]+$/, '')
  return basename(trimmed) || trimmed || String(cwd)
}

/** Сравнение папок так же, как при нормализации. */
export function sameCwd(a, b) {
  const left = normalizeCwd(a)
  return left !== '' && left === normalizeCwd(b)
}

/** Уникальный список открытых сессий по cwd; путь — из открытых сессий. */
export function workspaceList(sessions) {
  const seen = new Set()
  const workspaces = []
  for (const session of Array.isArray(sessions) ? sessions : []) {
    const cwd = session?.header?.cwd
    if (!isValidCwd(cwd)) continue
    const key = normalizeCwd(cwd)
    if (seen.has(key)) continue
    seen.add(key)
    workspaces.push({
      id: session.id,
      cwd,
      label: workspaceLabel(cwd),
      sessionId: session.id,
    })
  }
  return workspaces
}
