<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/dsh-learning-white.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/dsh-learning-dark.svg">
    <img src="assets/dsh-learning-dark.svg" width="88" height="88" alt="dsh-learning icon">
  </picture>

  <h1>dsh-learning</h1>

  <p><b>A personal tutor for DeepSeek Harness: from diagnosis to practice and a knowledge graph.</b></p>

  <p>
    <a href="https://github.com/M4rester/dsh-learning/releases/latest"><img alt="GitHub release" src="https://img.shields.io/github/v/release/M4rester/dsh-learning?label=release&color=4d6bfe"></a>
    <a href="https://github.com/M4rester/dsh-learning/actions/workflows/test.yml"><img alt="Tests" src="https://github.com/M4rester/dsh-learning/actions/workflows/test.yml/badge.svg"></a>
    <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-2ea44f"></a>
    <img alt="Supports DeepSeek Harness 0.4.0-rc.1+" src="https://img.shields.io/badge/DSH-0.4.0--rc.1%2B-4d6bfe">
  </p>

  <p>
    🌏 <a href="README.md">Русский</a> · <b>English</b>
  </p>

  <p>
    <a href="#features">Features</a> ·
    <a href="#screenshots">Screenshots</a> ·
    <a href="#install">Installation</a> ·
    <a href="#quick-start">Quick start</a> ·
    <a href="#how-it-works">How it works</a> ·
    <a href="#data">Data</a> ·
    <a href="#upgrade">Upgrading</a> ·
    <a href="#limitations">Limitations</a> ·
    <a href="#development">Development</a>
  </p>
</div>

---

**dsh-learning** adds a **Learning** preset and a separate **Learning** page to DeepSeek Harness. The model does not hand out a ready answer: it first finds the edge of your understanding, agrees on a plan of small ideas, explains them step by step, and checks each idea through practice. Confirmed ideas are saved in your workspace's knowledge graph.

> [!NOTE]
> **Version 0.4.1** is a bug-fix release. The core 0.4.0 features are tested on DeepSeek Harness **0.4.0-rc.1** in the Web profile and DeepSeek Harness Desktop (Electron/Chromium); 0.4.1 has **227/227** automated tests, and CI passes on Ubuntu and Windows with Node 22. The plugin is distributed through GitHub Releases and source code; it is not published on npm yet. **The plugin UI is currently Russian-only** — English localization is planned for a future release.

<div align="center">
  <img src="docs/screenshots/learning.png" alt="Learning page: lesson overview, next action, plan progress, tabs and a review reminder" width="100%">
  <br>
  <sub>The Learning page: lesson overview, next action, plan steps and reminders.</sub>
</div>

<a id="features"></a>

## ✨ Features

- **The Learning preset.** Diagnostics → an agreed plan → prediction, explanation and a check for each step → a final recap → practice. After a mistake the model re-explains the idea and checks it again.
- **Learning cards.** Multiple-choice questions, “I don't know”, a custom answer field, confidence from 0 to 100%, notes and drafts. The correct answer and feedback stay hidden until you submit. An untouched confidence slider is not treated as an answer.
- **A six-tab Learning page.** Overview, Review, Knowledge graph, Progress, Mistakes and History. Pick a workspace, lesson and period; see a summary and a “Next action”; loading, empty and error states; light and dark themes; responsive layout; keyboard navigation.
- **An interactive knowledge graph.** Nodes are claims, arrows go from prerequisite to conclusion. Select a node, open its details, search, filter by status, zoom, pan, reset the view, switch to a list, and see warnings about cycles and missing links.
- **Progress and review.** Four charts: practice attempts by day, success rate, current idea statuses and the review queue by due date. Periods: 7, 30, 90 days or all time; values can be inspected with a click or from the keyboard.
- **Mistakes and history.** Failed practice attempts are grouped by idea, while gaps in the lesson plan are shown separately. History shows practice attempts and unfinished tries with filters.
- **Review reminders.** One daily task per workspace through DSH's built-in scheduler. Off by default; you choose the time and IANA time zone.
- **Practice from the page.** “Practice” and “Retry” buttons send a request to the selected workspace's session. If sending is not possible, the prepared text is shown with copy and open-session buttons — no hidden automatic sending.
- **Multiple lessons in one workspace.** `learn_lessons` lists lessons and selects the current one for the session; `learn_start` creates a new lesson without deleting older ones. Data from 0.3.0 can be read without changes and is migrated lazily on the first write, with a mandatory backup.
- **Dictation in card fields.** Recording happens in the browser, and the speech provider selected in DSH performs recognition through the built-in `ctx.speechToText`. The plugin has no speech engine of its own, does not store audio, does not write the transcript to `learning/` or logs, and never submits an answer automatically. Inserted text stays ordinary field content and can end up in the browser's answer draft.
- **Your data stays with you.** Lessons, the graph, journals and settings live in the `learning/` folder of your workspace. The plugin has no servers or telemetry of its own.

### What's in 0.4.0

```mermaid
flowchart LR
    A["Foundation<br/>multiple lessons,<br/>locks"] --> B["Migration<br/>0.3.0 → 0.4.0"]
    B --> C["Tools<br/>and analytics"]
    C --> D["Learning page<br/>review, mistakes,<br/>history, graph"]
    D --> E["Reminders"]
    E --> F["Progress charts<br/>and dictation"]
```

0.4.1 is a bug-fix release on top of this foundation: no new features, dependencies or data format changes.

<a id="screenshots"></a>

## 📸 Screenshots

| Review | Knowledge graph |
|:---:|:---:|
| [![Review: due dates, overdue and upcoming reviews, and ideas without a scheduled date](docs/screenshots/review.png)](docs/screenshots/review.png) | [![Knowledge graph: a diagram of claims with statuses, links and a details panel](docs/screenshots/knowledge-graph.png)](docs/screenshots/knowledge-graph.png) |
| *Due dates by local day, reasons and practice.* | *Graph of claims, statuses and links.* |

| Progress | Mistakes |
|:---:|:---:|
| [![Progress: attempts over time, success rate, idea statuses and the review queue](docs/screenshots/progress.png)](docs/screenshots/progress.png) | [![Mistakes: lesson plan gaps grouped and shown separately](docs/screenshots/errors.png)](docs/screenshots/errors.png) |
| *Charts built from real practice records.* | *Mistakes by idea and lesson plan gaps.* |

| Graph list | Reminders |
|:---:|:---:|
| [![Knowledge graph as a list: the same claims, statuses and a select button](docs/screenshots/knowledge-graph-list.png)](docs/screenshots/knowledge-graph-list.png) | [![Daily reminder card: time, time zone and toggle](docs/screenshots/reminders.png)](docs/screenshots/reminders.png) |
| *A list is an alternative to the diagram.* | *A daily reminder, off by default.* |

| Multiple-choice card | Open question |
|:---:|:---:|
| [![Learning card: answer choices, a custom answer field, confidence and notes](docs/screenshots/question-choice.png)](docs/screenshots/question-choice.png) | [![Learning card: an open question, an answer field, confidence and an “I don't know” button](docs/screenshots/question-open.png)](docs/screenshots/question-open.png) |

| Diagnostics and feedback | Lesson plan |
|:---:|:---:|
| [![Diagnostics results: an incorrect and a correct answer, each with the right answer and an explanation](docs/screenshots/diagnostics.png)](docs/screenshots/diagnostics.png) | [![Approving a seven-step lesson plan with a start button](docs/screenshots/lesson-plan.png)](docs/screenshots/lesson-plan.png) |

<a id="install"></a>

## 🚀 Installation

**Requirements:** DeepSeek Harness **0.4.0-rc.1** (tested; the manifest accepts `^0.4.0-rc.1`). CLI installation needs Node.js and pnpm, for example `npm install -g pnpm`. Desktop only needs the app itself.

The plugin is not published on npm. Use the ready-made tarball from [GitHub Releases](https://github.com/M4rester/dsh-learning/releases/latest) or the source at tag `v0.4.1`.

### Option 1. Release tarball (CLI, `web` profile)

1. Download `dsh-learning-0.4.1.tgz` from the release page into a permanent folder.
2. Install the package and start Harness (use an absolute path; the examples are for PowerShell):

```powershell
npx @deepseek-ai/dsh@0.4.0-rc.1 plugin --profile web add "C:\Downloads\dsh-learning-0.4.1.tgz"
npx @deepseek-ai/dsh@0.4.0-rc.1 web
```

If DeepSeek Harness is already installed, replace `npx @deepseek-ai/dsh@0.4.0-rc.1` with `dsh` in both commands. If the bundle does not appear among active bundles, add `dsh-learning` to `dsh.profile.bundles` in `$DSH_HOME/profiles/web/package.json` and restart Harness.

### Option 2. Source checkout (CLI, `web` profile)

```powershell
git clone --branch v0.4.1 --depth 1 https://github.com/M4rester/dsh-learning.git
npx @deepseek-ai/dsh@0.4.0-rc.1 plugin --profile web add "C:\absolute\path\to\dsh-learning"
npx @deepseek-ai/dsh@0.4.0-rc.1 web
```

Keep the folder where it should live permanently: when installed from a local folder, Harness links to that folder. Use an absolute path — the `plugin add` command runs from the profile directory.

### Option 3. DeepSeek Harness Desktop

1. Download the repository at tag `v0.4.1` (or unpack the archive) into a permanent folder.
2. Open **Plugins → Add plugin** and point it to the absolute path of the `dsh-learning` folder.
3. Enable the `dsh-learning` bundle. If it does not appear or does not activate, restart the app.
4. Create a new session, pick a workspace and select the **Learning** preset.

Paths and commands in the examples are for Windows/PowerShell; on other systems use your own absolute paths.

<a id="quick-start"></a>

## 🎓 Quick start

1. Open the workspace where you want to learn in Harness.
2. Create a new session and select the **Learning** preset.
3. Type something like “Explain gradient descent to me” or “Let's practice”.
4. Answer the diagnostic questions and approve the plan.
5. Open the **Learning** page from the sidebar. If it is empty before the first lesson starts, that is normal: data appears after the first `learn_*` calls.

<a id="how-it-works"></a>

## 🧭 How it works

| Stage | What the plugin does |
|---|---|
| Diagnostics | Checks what you already understand and explains every answer. |
| Plan | Proposes a sequence of small ideas and gets your approval. |
| Step by step | You make a prediction, get an explanation and take a check. A mistake opens the idea again. |
| Recap | You restate the material in your own words; only then can ideas be saved to the graph. |
| Practice | You solve problems and come back to ideas when they are due for review. |
| Graph and history | Confirmed ideas, links, attempts and results are stored in `learning/` and shown on the page. |

The Learning page has six tabs: **Overview** (current step and progress), **Review** (due dates by the browser's local day), **Knowledge graph** (diagram and list), **Progress** (four charts), **Mistakes** (failed practice and plan gaps) and **History** (practice and unfinished attempts).

### Practice from the page in one click

```mermaid
sequenceDiagram
    actor U as Learner
    participant P as Learning page
    participant S as DSH session
    U->>P: Practice / Retry
    P->>S: practice request
    alt request sent
        S-->>U: task in chat
    else sending unavailable
        P-->>U: prepared text, copy and open-session buttons
    end
```

<a id="data"></a>

## 🔐 Data and privacy

Everything lives in the `learning/` subfolder of your workspace:

```text
learning/
├─ lessons/index.json          # lesson list and the lesson selected per session
├─ lessons/<id>/lesson.json    # topic, plan, progress, probes, recap
├─ propositions.jsonl          # graph claims
├─ chains.jsonl                # links between claims
├─ sources.jsonl               # claim sources
├─ attempts.jsonl              # diagnostic and practice attempts
├─ practice.jsonl              # practice problems, answers and results
├─ graph.svg, graph.md         # diagram and its text version for the right tab
├─ reminders.json              # reminder settings (after they are changed)
└─ backups/                    # migration backups
```

- **No servers or telemetry of its own.** The contents of `learning/` may enter the model's context during a lesson, like other session data.
- **Dictation.** Audio goes to the DSH speech provider chosen by the user; if that provider is cloud-based, the UI warns about it. The plugin does not write audio or transcripts to `learning/` and does not log them. Inserted text remains ordinary answer content: like manual input, it can be saved in the browser's draft (`localStorage`, key `dsh-learning:draft:*`).
- **File protection.** A guard prevents the model's file tools from modifying `learning/` through `write`, `edit`, `apply_patch` and mutating `str_replace_editor` commands. This is protection against accidental changes, **not an OS sandbox**: shell, external processes, `run_code`, MCP and third-party tools can bypass it. Keep backups or use version control for important material.

### How your data is protected

Structured files (`lesson.json`, indexes) are written through a temporary file and an atomic replace:

```mermaid
flowchart TD
    A["Data change"] --> B["In-process queue"]
    B --> C["Cross-process<br/>file lock"]
    C --> D["Write to a temporary file"]
    D --> E["Atomic replace"]
```

`.jsonl` logs are appended line by line; the file is not replaced.

<a id="upgrade"></a>

## 🔄 Upgrading from 0.3.0

1. Back up the workspace's `learning/` folder. Migration also creates its own copy in `learning/backups/`, but an independent backup is safer.
2. Update the plugin to `0.4.1` (the release tarball, tag `v0.4.1`, or a source folder) and **restart Harness**.
3. Open a session in the workspace. Old data can be read before migration.
4. The first mutating action (`learn_start`, answers, practice, `learn_lessons(select)`, writing reminder settings) starts the lazy migration with a backup. On failure the source files stay in place, and a retry is safe.
5. Check your lessons with `learn_lessons` and on the Learning page.

Details, backup layout and rollback: [data migration 0.3.0 → 0.4.0](docs/migration-v0.4.0.en.md) ([на русском](docs/migration-v0.4.0.md)).

**Behavior changes:** an untouched confidence slider is no longer sent as `50` (the data gets `confidence: null`); answer drafts moved to version 2, so version 1 drafts are not restored. Version 0.4.0 adds multiple lessons per workspace, progress charts, overview polish and in-card dictation.

**Remove from the `web` profile:**

```powershell
npx @deepseek-ai/dsh@0.4.0-rc.1 plugin --profile web remove dsh-learning
```

In Desktop, disable or remove the bundle on the **Plugins** page. Removing the plugin does not delete `learning/`. Delete reminders created by the plugin through the reminder card before removing it; otherwise they remain in the Harness schedule.

<a id="limitations"></a>

## ⚠️ Limitations

- **The model grades free-form answers.** Recaps and problems are judged by meaning, so grading can be wrong. A single-choice question with one unambiguous answer is checked in code.
- **The correct answer is visible in the tool call log.** It never appears in the card or the question request, but it remains in `learn_*` arguments, the Trajectory tab and Harness session files.
- **The guard is not an OS sandbox.** It covers the listed file tools, but not shell, external processes, `run_code`, MCP or third-party tools.
- **An unfinished question is not guaranteed across a Host restart.** Reloading the page while the Host is alive restores the card and draft; after a Host restart DSH does not restore an arbitrary plugin question.
- **Reminders only work while Harness is running.** After downtime, only the latest missed trigger is delivered. Settings are tied to workspaces in open sessions; moving a workspace changes the reminder key, so the old task is no longer found by its marker.
- **Dictation needs DSH's voice bundle and a ready selected provider.** Without `speechToText`, a prepared provider or microphone permission, the button is disabled with a clear reason while manual input keeps working. The Web client needs a secure context (HTTPS or `localhost`). There is no separate language picker in the card — the saved DSH selection is used. Russian is not explicitly listed by DeepSeek cloud or SenseVoice, so recognition quality depends on the provider. Limits are 120 seconds and 4 MiB. Changing focus does not redirect the insertion into another field, and text selected during recording is replaced by the transcript.
- **Check history is incomplete.** `learn_probe` and `learn_check` do not write timed, graded events; charts and history are built from `practice.jsonl` and `attempts.jsonl`. A separate check-event log is planned for the future.
- **Old practice records without a `lesson` field.** They belong to a lesson only when `targets → sources` resolves unambiguously; ambiguous records appear only in the all-lessons scope and are marked in history as “lesson not determined”.
- **Rollback after migration is only possible from a backup.** Version 0.3.0 does not understand the new `lessons/` layout; without a copy the active lesson cannot be restored. Running 0.3.0 and 0.4.0 against the same folder at the same time is not supported.
- **The plugin UI is Russian-only for now.** English localization is planned for future releases; this README and the [Russian README](README.md) are already available in both languages.
- **The target platform is Windows.** Client-side path normalization lowercases the path on every platform, so on POSIX paths that differ only by case can collide.
- **Large graphs.** Above 300 nodes a list opens by default; the diagram renders the whole filtered set and can be slow. The right-side tab only previews `graph.svg`; files larger than 2 MiB and unsafe constructs are rejected.

<a id="development"></a>

## 🛠️ Development

The plugin needs no build step and adds no runtime dependencies. Tests need Node.js (tested on 24.15.0):

```powershell
npm test
```

There are currently **227 tests**: storage and locking, migration, `learn_*` tools, analytics, the Dashboard API, SSE, client-side page functions, the graph, reminders, question cards, the guard and dictation. In scenario tests, SDK registration and user answers are stubbed while file storage is real. The same checks run in CI on Ubuntu and Windows with Node 22. Before publishing, inspect the package contents with `npm pack --dry-run`.

### Test growth

The chart shows test growth during 0.4.0 development; 0.4.1 added regression checks for its fixes.

```mermaid
xychart-beta
    title "Tests during 0.4.0 development"
    x-axis ["T01", "T03", "T04", "T05", "T06", "T09", "T07", "T08", "T12", "Release"]
    y-axis "Tests" 0 --> 240
    bar [59, 112, 117, 132, 140, 146, 151, 156, 179, 217]
```

T01–T12 are checkpoints of the 0.4.0 work.

Contribution rules, testing requirements and data-safety rules are in [CONTRIBUTING.md](CONTRIBUTING.md) (in Russian).

Main files:

- `cordis.patch.yml` — the Learning preset, the model instruction and attached tools;
- `lib/tools.js` — `learn_*` tools;
- `lib/store.js`, `lib/lessons.js`, `lib/lock.js`, `lib/migration.js` — storage, multiple lessons, locks and migration;
- `lib/analytics.js`, `lib/dashboard.js`, `lib/workspace.js`, `lib/events.js` — analytics, Dashboard API, SSE and routes;
- `lib/reminders.js` — reminders through `ctx.schedule`;
- `lib/dictation.js` — Host routes for dictation through `ctx.speechToText`;
- `lib/client.js` — the Learning page, question cards, graph and graph tab;
- `lib/graph.js` — safe `graph.svg` serving for the right tab;
- `lib/guard.js` — protection of `learning/`.

<details>
<summary><b>Tools and HTTP routes</b></summary>

**Model tools:** `learn_start` (start, continue or create a lesson), `learn_lessons` (list lessons and select the current one), `learn_probe` (diagnostics), `learn_plan` (plan), `learn_predict` (prediction), `learn_check` (check), `learn_assess` (grade a free-form answer), `learn_recap` (final recap), `learn_save` (save to the graph), `learn_graph` (due dates and graph), `learn_problem` (practice problem), `learn_grade` (grade practice).

**Host routes:**

- `GET /plugins/dsh-learning/dashboard` — page data. Without parameters it returns the workspace list; with `cwd` (or the legacy `session`), `lesson` and `period` (`7|30|90|all`) it returns lessons, claims, chains, practice, attempts, summary, review queue, mistakes and history.
- `GET /plugins/dsh-learning/events` — SSE: `learn_*` results and `{"type":"schedule"}` when the schedule changes.
- `GET /plugins/dsh-learning/graph?session=<id>` — safe preview of an open session's `graph.svg`.
- `GET /plugins/dsh-learning/reminders?cwd=...` — reminder status; `POST` with `{action: "enable" | "update" | "disable", cwd, time?, timeZone?}`. Errors: 400 for invalid data, 404 for an unknown folder, 409 without lessons or on a schedule conflict, 413 for a body over 4096 bytes, 503 without `ctx.schedule`.
- `GET /plugins/dsh-learning/dictation` — readiness of the selected speech provider, reason if unavailable, location, languages, a Russian-language warning and limits.
- `POST /plugins/dsh-learning/dictation/transcribe` — JSON `{audioBase64}` with canonical 16 kHz mono PCM16 WAV. The server validates base64, WAV, 4 MiB and 120 seconds, then calls `ctx.speechToText.resolve({audio})` and `transcribe` with cancellation; 503 without the service or a ready provider.

**Formats:** `lesson.json` uses `schemaVersion: 2`; answer drafts in `localStorage` (`dsh-learning:draft:*`) use version 2; `reminders.json` uses `schemaVersion: 1`. The right GraphTab previews `graph.svg` without node selection or editing. The interactive graph on the page is built from `propositions.jsonl` and `chains.jsonl`.

</details>

<a id="license"></a>

## 📄 License

This project is released under the **MIT** license. © 2026 Anton Marester (M4rester). See [LICENSE](LICENSE) for the full text.
