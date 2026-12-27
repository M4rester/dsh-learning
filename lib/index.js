/** Host-часть строки, которая подключает браузерный модуль и голосовой ввод. Инструменты живут в `./tools`. */
import { createEngine, voiceRoutes } from './voice.js'

export const name = 'dsh-learning'

export function apply(ctx, config) {
  ctx.inject(['webServer'], (child) => {
    const engine = createEngine({ model: config?.voiceModel, worker: config?.voiceWorker })
    child.effect(() => () => engine.stop(), 'dsh-learning: voice worker')
    for (const route of voiceRoutes(engine)) {
      child.effect(() => child.webServer.register(route), `dsh-learning: ${route.path}`)
    }
  })
}
