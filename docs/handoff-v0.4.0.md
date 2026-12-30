# Передача сессии dsh-learning v0.4.0

Дата: 2026-12-31. STOP-точка: **T01–T06 завершены; T07 и следующие тикеты не начаты.** Незакоммиченных изменений кода нет; эта передача — отдельный docs-коммит. Следующая сессия продолжает с **T09** (порядок по зависимостям: T05 → T06 → T09 → T07/T08; T10 зависит от T01,T06).

## Git

- Ветка: **`feature/v0.4.0`**.
- База: `main` = `origin/main` = `ff0f569` (release 0.3.0).
- Коммиты:
  - `5002b0b` — chore: удалены дубли `.agents/skills`;
  - `531ba1f` — docs: research/spec/tasks/prototype;
  - `40cfb66` — docs: утверждённые решения и состав;
  - `4e07a44` — **T01** (`feat: add multi-lesson store and file locking`);
  - `4ec36a3` — docs: handoff и статус после T01;
  - `ccb3b01` — **T02** (`feat: migrate 0.3.0 learning data with backup and recovery`);
  - `846cecb` — docs: handoff и статус после T02;
  - `198a241` — **T03** (`feat: add multi-lesson tools and lazy migration trigger`);
  - `f144824` — docs: handoff и статус после T03;
  - `7ee6066` — **T04** (`feat: treat untouched confidence as unspecified`);
  - `2f363b6` — docs: handoff и статус после T04;
  - `aa05fe4` — **T05** (`feat: add learning analytics and dashboard API v2`);
  - `7fc33fd` — **T06** (`feat: add learning dashboard shell and overview`);
  - документация этой передачи — отдельный docs-коммит, последний в `git log`.
- Рабочее дерево после docs-коммита должно быть чистым. Push, merge, теги не выполнялись.
- `package.json`, `package-lock.json` и `@deepseek-ai/*` не менялись; реальные `learning/` не затрагивались; миграция на реальных данных не запускалась.

## Что завершено

T01–T04 остаются в силе; подробности — в истории коммитов и в предыдущей редакции handoff (`2f363b6`). Кратко: T01 — store нескольких уроков, индекс, per-session выбор, файловая блокировка; T02 — миграция 0.3.0 → 0.4.0 с backup/восстановлением ([migration-v0.4.0.md](migration-v0.4.0.md)); T03 — `learn_lessons`, текущий урок в `learn_*`, D7-триггер; T04 — уверенность: нетронутый слайдер = `null`, черновик v2.

- **T05 завершён и закоммичен `aa05fe4`:**
  - `lib/analytics.js` — чистые функции: `knowledgeStatus`, `reviewGroups`, `lessonSummary`, `periodStats`, `errorsByIdea`, `historyRows`, `lessonIdsForPractice`, `propositionsForLesson`, `statusCounts`, `indexAttempts`, `isAllScope`, `timeOf`/`compareByAt`/`compareByAtDesc`, `normalizePeriod`, `inPeriod`, `localDayRange`.
  - `lib/workspace.js` — нормализация/валидность cwd, подпись, уникальный список открытых папок.
  - `lib/dashboard.js` — `dashboardData` (ответ `version: 2`) и маршрут: `workspaces` с `cwd`/`label`/`sessionId`/`id`, доступ по `cwd` только из открытых сессий и по legacy `session`, `lesson`/`period`, ошибки 400/404/405/500 с русским `error` и без утечки путей; ответ содержит `lessons`, `defaultLessonId`, `activeLessonId`, `lesson` (узлы с `debt/needGoal/predicted/askedCount/pending/probes`), `propositions` (`status`, `review`, `lessonIds`, `lastPractice`, `practiceCount`, `errorCount`), `chains`, `practice` (с `problem`/`lessonIds`, битые строки пропущены), `attempts`, `summary`, `statusCounts`, `reviewQueue`, `due` в старом смысле `learn_graph`, а также аддитивно `sources`, `errorsByIdea`, `history`.
  - `lib/events.js` — `cwd` (нормализованный) в событии `tools/result` для `learn_*`, `sessionId`/`tool` сохранены; событие без сессии по-прежнему null.
  - `lib/client.js` — `createLiveUpdates.subscribeWorkspace(cwd, listener)` (нормализация разделителей/регистра), `subscribeSession` сохранён.
  - `test/analytics.test.js` — 9 тестов; расширены `test/dashboard.test.js`, `test/events.test.js`, `test/live.test.js`.
  - Полный `npm test`: **132/132** на момент T05 (после review).
  - Code-review Standards+Spec — два раунда. Подтверждённый **major** (битые строки `practice.jsonl` валили весь dashboard) исправлен; исправлены minor/nit: нормализация probes, группа `unscheduled`, коллизия реального id `all`, нормализация cwd клиент/сервер, завершающий разделитель в label, legacy `createdAt/updatedAt = null`, дубли компараторов/`indexAttempts`, `lesson=all` не затеняет реальный id.
- **T06 завершён и закоммичен `7fc33fd`:**
  - `lib/client.js` — новый `Dashboard`: выбор папки (`cwd`/подпись) и урока, период 7/30/90/all, заголовок урока, сводка из `summary` T05, `next action` по D5, 6 вкладок (roving tabindex, стрелки/Home/End, `aria-selected`, только активная `aria-controls`, `role=tabpanel`), состояния loading/empty/error (`aria-live`/`role=alert`), «Обновить» + время, немедленная очистка и abort при смене cwd/урока/периода, SSE по `cwd` с debounce без polling, localStorage `dsh-learning:view:dashboard` (`{ cwd, lessons: { [cwd]: lessonId }, tab, period }`) с валидацией/fallback, темы через `--dsw-alias-*` с fallback и классы `dsl-`, адаптив, `prefers-reduced-motion`.
  - «Обучение»: цель, прогресс/шкала шагов, текущий шаг, раскрываемые идеи (`aria-expanded`), предпосылки с названиями или предупреждением о битой ссылке, последние пробы/практика (фильтр по `lessonIds`/`lesson`), связь с графом, следующее действие; шкала шагов (✓/↻/◐/○) явно отделена от статусов графа.
  - Чистые экспорты для node-тестов: `DASHBOARD_TABS/PERIODS/STATE_KEY`, `normalizeDashboardTab/Period`, `dashboardPeriodLabel`, `dashboardScopeLabel`, `resolveDashboardWorkspace/Lesson`, `read/writeDashboardPrefs`, `formatDashboardDate/Percent`, `planStepStatus`, `planStepNextAction`, `dashboardSummary`, `nextDashboardAction`, `nodeRecentActivity`.
  - `test/dashboard-client.test.js` — 8 тестов. Полный `npm test`: **140/140**.
  - Code-review Standards+Spec — два раунда; blocker/major нет. Исправлены minor/nit: флеш пустого состояния, сохранение данных/раскрытия при SSE-обновлении, выход из 404 удалённого урока, гонка/abort списка папок, ошибка при невалидном JSON, висячие `aria-controls`, `aria-expanded` boolean, дубли (`normalizeLessonPrefs`, заголовки вкладок), сохранение `practice`-флага для T09, учёт `lessonIds` в активности идеи.
- Исследование диктовки — без изменений: [research/v0.4.0-dictation.md](research/v0.4.0-dictation.md); код O3 не писался.

## Тесты и среда

- Итоговый полный `npm test` после T06 и review: **140/140** (несколько прогонов; последний — после добавления теста all-scope в `test/dashboard-client.test.js`).
- Базовый прогон перед T05: 117/117 (повторный; первый прогон упал на флейке `test/migration.test.js`).
- Зафиксированный флейк существующего migration-теста: `ENOENT` на `*.tmp` в снимке (`walk`/`legacySnapshot` успевает увидеть `.lesson.json.MIGRATING-*.tmp` или `lessons/INDEX.JSON.tmp`). Наблюдался на первом базовом прогоне и один раз на review T06; повторные прогоны зелёные. Причина не в T05/T06; не ослаблять тест, разобрать/стабилизировать в T11 или отдельным минимальным исправлением.
- Под ограниченной песочницей `node --test` падает с `spawn EPERM` — известное ограничение среды; тесты подтверждаются только фактическим прогоном с полным доступом к ФС.

## Остаточные ограничения T05 (не скрывать)

1. `reviewQueue.overdue/today/upcoming` сервер считает по локальным суткам **Host**, а D3 требует для показа локальное время **браузера**. T07/T08 должны пересчитывать группы на клиенте из `propositions[].review.due` и `now` из ответа. `summary.reviewCount` и `next action` используют статус `review` (`due <= now`) и от часового пояса не зависят.
2. Появилась группа `unscheduled` (проверенные идеи без валидного срока; не «Просрочено»). Это дополнение к перечню D3/T07 — учесть в UI T07.
3. `lesson=all` — псевдо-охват «все уроки», работает только если в папке нет реального урока с id `all` (иначе выбирается сам урок). Клиент T06 `lesson=all` не запрашивает.
4. Ответ dashboard расширен относительно §4.1 (аддитивно): `sources`, `errorsByIdea`, `history`, `reviewQueue.unscheduled`, `lessons[].legacy/nodesDone/nodesTotal`. Зафиксировано в заметке T05 в issues и в §4.1 спецификации (уточнение реализации).
5. Битые строки `practice.jsonl` (не объект, нет/невалидная `at`) пропускаются в аналитике и в ответе `practice`; строка с не-массивом `targets` сохраняется с `targets: []` и не привязывается к уроку/не входит в охват урока. Это осознанная санитизация; сырые файлы не переписываются.
6. Клиентская нормализация cwd (`workspacePathKey`) приводит к нижнему регистру на всех платформах; на POSIX пути, различающиеся только регистром, могут совпасть (на Windows — целевая платформа — поведения верное, прямые/обратные слеши и хвостовой разделитель учтены). Серверный `normalizeCwd` регистронезависим только на win32.
7. Для legacy-урока `lessons[].createdAt/updatedAt` возвращаются как `null` (в legacy-файле этих полей нет).
8. Dashboard читает файлы на каждый запрос без кэша; производительность на больших журналах не измерялась.
9. `learn_graph`, `practice.jsonl`, `attempts.jsonl` не изменялись; `due` сохраняет прежнюю семантику.

## Остаточные ограничения T06 (не скрывать)

1. Вкладки «Повторение», «Граф знаний», «Прогресс», «Ошибки», «История» — честные заглушки «появится в следующем обновлении» (T07/T08/O1). В финальный релиз они не должны попасть как заглушки.
2. Живой DOM/темы/адаптив/клавиатура/SSE в браузере не проверялись; node-тесты покрывают только чистые функции. Компонент в node-тестах не рендерится — проверка в T11.
3. `Dashboard` — одна длинная функция (~430 строк); разбиение на подкомпоненты отложено (разделы T07/T08 добавят свои компоненты). Читаемость — кандидат на рефакторинг в T07/T08/O2.
4. Литеральный цвет `#fff` у текста primary-кнопки (акцент); остальные цвета — токены `--dsw-alias-*` с fallback.
5. `renderAttempt` использует `key: index` (список заменяется целиком; риск низкий).
6. После автоматического выбора/смены `cwd` список папок запрашивается повторно (эффект с deps `[tick, cwd]`; корректность важнее лишнего GET).
7. Латентная несогласованность `lesson=all`: `dashboardSummary.hasLesson` учитывает `scope:'all'` при наличии уроков, но `nextDashboardAction` и `renderLearning` при `lesson:null` показывают «начните урок»/«уроков пока нет». Клиент T06 не запрашивает `all`; при добавлении селектора «Все уроки» (T07/T08) согласовать.
8. `next action` с `practice: true` (случай «всё повторено») пока только переводит в раздел «Повторение»; реальное действие практики — T09.
9. Кнопка «Обновить» доступна и при пустом `cwd` (перезапрашивает список папок); подписки на открытие новой сессии без polling нет — после открытия сессии нужно нажать «Обновить» (текст пустого состояния это говорит).
10. Счётчики на вкладках не выводятся (не требовались T06); проверить в живой проверке T11.

## Остаточные ограничения T01–T04 (кратко; полная версия — в `2f363b6`)

- T04: черновики 0.3.0 (version 1) очищаются; `confidence: null` = «не указано» (не 0 и не 50) — новые аналитические расчёты это соблюдают; в тексте для модели остаётся `Уверенность…: null`; серверный и клиентский разбор `custom` различаются на необычных входах; живой UI слайдера — T11; T12: зафиксировать 50→null и черновик v2 в CHANGELOG/README/отчёте.
- T03: `ensureLessonsMigratedLocked` при готовом индексе не валидирует чужие уроки; восстановимые состояния определяются по русским подстрокам ошибок; `learn_lessons(select)` на legacy с несуществующим id может оставить backup/индекс; `lessonsView` без общей блокировки; пустые `catch` в чтении archive; hint-цепочка без отдельного теста; `learn_graph` перерисовывает graph.svg при чтении legacy; `test-helpers/tools.js` подменяет относительные импорты `tools.js`.
- T02: одновременная работа 0.3.0 и 0.4.0 с одной папкой не поддерживается; archive-only fail-closed; backup без manifest не используется; recovery-backup может дублироваться при повторном сбое repair.
- T01: узкая гонка reaper-guard; при отказе взять guard main lock живёт до TTL.

## Утверждённые архитектурные решения

- D1: `learning/lessons/index.json` + `learning/lessons/<id>/lesson.json`; общие `propositions/chains/sources/attempts/practice/graph.*` в корне; активный урок на сессию; `learn_lessons`.
- D2: общий граф папки с фильтром «выбранный урок / все уроки».
- D3: статусы знаний: изучено / требует повторения / не проверено; в UI различать освоение идеи и наступивший срок; шаги урока — отдельная шкала; `learn_graph` сохраняет старый `due`.
- D4/D5: собственный SVG без новых зависимостей; макет A; O2 — необходимый объём.
- O1 (графики) — обязательный в 0.4.0. O3 (диктовка) — в 0.4.0, но реализация после согласования подхода/рисков. O4 (`events.jsonl`) — отложен.
- D7: ленивая миграция с обязательной резервной копией — подключена в T03. D8: одно ежедневное напоминание на папку, `new_once` Learning. D9: без нового журнала событий. D10: период по умолчанию 30, 7/30/90/всё.

## Статус по областям

| Область | Состояние на STOP-точке |
|---|---|
| Данные и миграция | T01–T03 завершены; legacy читается без записи, миграция с backup; реальные данные не трогались. |
| Аналитика и API | T05 завершён: статусы D3, периоды, ошибки/история, dashboard v2, SSE cwd; `due`/`learn_graph` не изменены. |
| Страница «Обучение» | T06 завершён: каркас, выбор папки/урока/периода, обзор, next action, 6 вкладок, состояния, темы/ARIA, localStorage, SSE. Живая проверка — T11. |
| Вкладки разделов | «Обучение» готова; «Повторение/Ошибки/История» (T07), «Граф знаний» (T08), «Прогресс» (O1) — заглушки. |
| Граф знаний | T08 не начат; старая вкладка `graph.svg` в правой панели работает; API T05 отдаёт `propositions/chains/sources`. |
| Графики прогресса | O1 не начат; прототип есть; данные `practice`/статусы из T05 есть. |
| Повторения | T07/T09/T10 не начаты; T09 нужен для кнопок практики. |
| Проверка ответов | T04 завершён; живая проверка UI — T11. |
| Напоминания | T10 не начат; `ctx.schedule` исследован, кода нет. |
| Диктовка | O3: только исследование; **нужно согласование** варианта адаптера ([research/v0.4.0-dictation.md](research/v0.4.0-dictation.md)); кода нет. |
| Подсказки модели | `cordis.patch.yml` не менялся в T05/T06. |
| Документация | README пока описывает 0.3.0 (обновляется в T12); handoff/process/issues обновлены этой передачей. |

## Следующий шаг

1. Прочитать первыми: `docs/process-v0.4.0.md`, `docs/handoff-v0.4.0.md`, `docs/research/v0.4.0.md`, `.scratch/v0.4/spec.md`, `.scratch/v0.4/issues/README.md` (T05/T06-заметки и T09/T07), `docs/migration-v0.4.0.md`, `docs/research/v0.4.0-dictation.md` (статус O3).
2. Проверить `git status` и `git log -5`; ожидать чистое дерево и HEAD docs-коммита после `7fc33fd`.
3. Начать с **T09** (зависит от T06): сначала живой probe `ctx.sessions.using/scope` + `conversation.send` в тестовой сессии; при рабочем API — кнопка/хелпер практики с русским запросом идеи/урока, переходом в сессию и статусом; при недоступности — честный fallback (открыть сессию/готовый текст), без кнопок-обманок и без автоматического запуска модели. Живые проверки — только на тестовой копии/тестовой сессии, затем убрать следы.
4. Далее: **T07** (повторения/ошибки/история; пересчёт групп по локальному времени браузера; заменить заглушки), **T08** (интерактивный граф; использовать `propositions/chains/sources` T05), **T10** (напоминания). O1/O2 — после T06, в объёме утверждённого состава; O3 — только после согласования подхода; O4 не входит в 0.4.0. T11 → T12.
5. Каждый тикет: тест → минимальный код → полный `npm test` → code-review Standards+Spec → отдельный коммит. Документацию передачи коммитить отдельно.
6. Никаких push/merge/тегов; реальные `learning/` не изменять; живые проверки — только на копиях/временных папках; T12: зафиксировать намеренное 50→null и формат черновика v2 в CHANGELOG/отчёте, обновить README.

## Открытые вопросы/блокеры

- **Диктовка (O3):** нужно согласование варианта A (host-маршрут + собственная запись MediaRecorder/Web Audio → WAV 16 кГц/моно/PCM16 → `ctx.speechToText`) и рисков; без этого O3 не реализуется. Русский язык у текущих провайдеров явно не заявлен (DeepSeek — только `auto`, SenseVoice — zh/en/yue/ja/ko); требуется живая проверка DeepSeek cloud.
- **T09:** API `conversation.send`/`sessions.using` не подтверждён живьём; возможен только fallback — определить в начале T09.
- **Вкладка «Все уроки»:** клиент T06 её не имеет; при добавлении (T07/T08) согласовать обработку `lesson=all`/`lesson:null` в `nextDashboardAction`/`renderLearning` (см. остаточное ограничение T06 №7).
- **Флейк migration-теста:** воспроизводился на существующем наборе (T02/T03), не связан с T05/T06; стабилизировать без ослабления проверок.
- **Прототип/исследование:** живой DSH UI для страницы/графика/напоминаний/диктовки всё ещё не проверялся; прототип проверялся только в headless Edge.
- **Контекст:** STOP-точка подготовлена после T06; следующая сессия начинает с T09 и не повторяет T01–T06.
