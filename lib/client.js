/**
 * Карточки инструментов обучения без аргументов: обычная карточка dsh выводит JSON вызова,
 * а в нём есть правильный ответ. Журнал Trajectory по-прежнему показывает всё.
 */
window.__ModuleLoader__.load({
  id: 'dsh-learning',
  factory(require) {
    const h = require('react').createElement
    const titles = {
      learn_start: 'Урок', learn_probe: 'Диагностика', learn_plan: 'План урока', learn_predict: 'Прогноз',
      learn_check: 'Проверка понимания', learn_save: 'Сохранение в граф знаний', learn_graph: 'Граф знаний',
      learn_problem: 'Задача', learn_grade: 'Результат практики',
    }
    const row = (title) => () => h('div', { style: { opacity: 0.65, fontSize: 13, padding: '2px 0' } }, `● ${title}`)
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('tool.call.toolview', () => {
          const disposers = Object.entries(titles).map(([key, title]) =>
            ctx.slots.register({ name: 'tool.call.toolview', key }, row(title)))
          return () => { for (const dispose of disposers) dispose() }
        })
      },
    }
  },
})
