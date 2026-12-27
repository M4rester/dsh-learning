import { rm } from 'node:fs/promises'

// Штатный retry fs.rm для Windows: снижает вероятность ENOTEMPTY, но не доказывает отсутствие внешних блокировок.
export function removeTemp(dir) {
  return rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
