import { dashboardRoute } from './dashboard.js'
import { eventsRoute, toolResultEvent } from './events.js'
import { graphRoute } from './graph.js'
import { learningGuard } from './guard.js'

export const name = 'dsh-learning'

export function apply(ctx, config) {
  ctx.inject(['webServer', 'sessions'], child => {
    const route = dashboardRoute(child, config)
    child.effect(() => child.webServer.register(route), 'dsh-learning: dashboard')
    const graph = graphRoute(child, config)
    child.effect(() => child.webServer.register(graph), 'dsh-learning: graph')
    const events = eventsRoute()
    child.effect(() => child.webServer.register(events.route), 'dsh-learning: events')
    child.effect(() => child.on('tools/result', exec => {
      const event = toolResultEvent(exec)
      if (event) events.publish(event)
    }), 'dsh-learning: tool results')
    child.effect(() => () => events.close(), 'dsh-learning: close event streams')
  })
  ctx.inject(['tools'], child => {
    child.effect(() => child.tools.guard(learningGuard(child, config)), 'dsh-learning: learning file guard')
  })
}
