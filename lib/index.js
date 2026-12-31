import { dashboardRoute } from './dashboard.js'
import { dictationRoute, dictationTranscribeRoute } from './dictation.js'
import { eventsRoute, scheduleChangedEvent, toolResultEvent } from './events.js'
import { graphRoute } from './graph.js'
import { learningGuard } from './guard.js'
import { remindersRoute } from './reminders.js'

export const name = 'dsh-learning'

export function apply(ctx, config) {
  ctx.inject(['webServer', 'sessions'], child => {
    const route = dashboardRoute(child, config)
    child.effect(() => child.webServer.register(route), 'dsh-learning: dashboard')
    const graph = graphRoute(child, config)
    child.effect(() => child.webServer.register(graph), 'dsh-learning: graph')
    const reminders = remindersRoute(child, config)
    child.effect(() => child.webServer.register(reminders), 'dsh-learning: reminders')
    const dictation = dictationRoute(child)
    child.effect(() => child.webServer.register(dictation), 'dsh-learning: dictation status')
    const transcribe = dictationTranscribeRoute(child)
    child.effect(() => child.webServer.register(transcribe), 'dsh-learning: dictation transcribe')
    const events = eventsRoute()
    child.effect(() => child.webServer.register(events.route), 'dsh-learning: events')
    child.effect(() => child.on('tools/result', exec => {
      const event = toolResultEvent(exec)
      if (event) events.publish(event)
    }), 'dsh-learning: tool results')
    child.effect(() => child.on('schedule/changed', () => {
      events.publish(scheduleChangedEvent())
    }), 'dsh-learning: schedule changes')
    child.effect(() => () => events.close(), 'dsh-learning: close event streams')
  })
  ctx.inject(['tools'], child => {
    child.effect(() => child.tools.guard(learningGuard(child, config)), 'dsh-learning: learning file guard')
  })
}
