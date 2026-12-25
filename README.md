# dsh-learning


## Установка (отдельный dsh + сервер Strata)

Нужны Node.js и pnpm (`npm i -g pnpm@10`). Распакуйте папку туда, где она будет лежать постоянно
(плагин подключается ссылкой), и выполните:

    npx @deepseek-ai/dsh plugin --profile web add /полный/путь/dsh-learning
    npx @deepseek-ai/dsh web

В интерфейсе выберите папку для учёбы и пресет **Learning** (в новой сессии, рядом с выбором папки,
или в Settings → General как пресет по умолчанию).

## Подключение Strata

Settings → Models → Add model provider → Custom model API:

- Base URL: `http://127.0.0.1:8080/v1` (порт смотрите в своей Strata)
- Protocol: OpenAI Chat Completions
- Model id: тот, что отдаёт `/v1/models`
- Context window: столько, с каким запущена модель (проверено в тесте значение 32768), max output 4096

Проверка самой Strata: `strata connect deepseek-harness --check` проверяет запрос и вызов инструмента.

Уровень размышлений (чтобы отвечал быстрее) добавляется в `~/.dsh/profiles/web/cordis.patch.yml`
у вашей модели:

    reasoningEfforts:
      off: none
      low: low
      medium: medium
      high: high

## Использование

- «Объясни мне X»: диагностика → план → по шагам (прогноз, объяснение, проверка) → граф знаний.
- «Давай потренируемся»: задачи по графу.
- Свободное поле в панели вопроса — «поле мыслей»: пишите рассуждения как есть.

Данные лежат в `learning/` внутри рабочей папки: `lesson.json`, `propositions.jsonl`,
`chains.jsonl`, `practice.jsonl`, `graph.md` (Mermaid).

## Настройка

- Методика: `cordis.patch.yml`, поле `persona.config.prefix`.
- `headroomTokens: 4096` рассчитан на небольшое окно.
- Веб-поиск не подключён. Чтобы дать модели веб, добавьте в `plugins` строку
  `@deepseek-ai/dsh-tool-web` (поиску нужен настроенный поставщик).
- Удаление: `npx @deepseek-ai/dsh plugin --profile web remove dsh-learning`.

## Ограничения

- Правильные ответы скрыты в чате, но видны во вкладке Trajectory и в `~/.dsh/sessions`.
- Правильность ответа к вопросу задаёт модель: локальная модель может ошибиться, проверяйте сомнительное.
- Нет канваса графа, субагентов, чтения PDF и интерактивных демо из LearnHarness.
- Один активный урок на рабочую папку.
