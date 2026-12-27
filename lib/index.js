import { dashboardRoute } from './dashboard.js'

export const name = 'dsh-learning'

export function apply(ctx, config) {
  ctx.inject(['webServer', 'sessions'], child => {
    const route = dashboardRoute(child, config)
    child.effect(() => child.webServer.register(route), 'dsh-learning: dashboard')
  })
}
