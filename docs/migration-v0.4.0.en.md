# Data migration 0.3.0 → 0.4.0

This guide describes the automatic migration of the `learning/` layout, the backup it creates, and how to roll back. Back up the `learning/` folder independently before upgrading.

## What changes

Version 0.3.0 keeps one lesson in `learning/lesson.json` and older lessons in `learning/archive/*.json`. Version 0.4.0 stores lessons in `learning/lessons/<id>/lesson.json` and keeps the lesson list in `learning/lessons/index.json`.

Shared journals (`propositions.jsonl`, `chains.jsonl`, `sources.jsonl`, `attempts.jsonl`, `practice.jsonl`), `graph.svg`, `graph.md` and the original `archive/` files are left in place.

The migration is implemented by `migrateLegacy()` in `lib/migration.js`. It is lazy: it starts before the first mutating action in 0.4.0. `learn_*` tools run it under the same file lock as the write (`ensureLessonsMigratedLocked` / `migrateLegacyLocked`, without taking the lock again). Reading old data before the first change does not write anything: `learn_lessons` without `select`, `learn_start` without arguments on ordinary legacy data, and `learn_graph` do not migrate. If the layout was damaged by an interrupted migration or a lost index, tools that read a lesson first complete the normal migration/repair and then retry the read.

## What the migration creates

1. A backup of all legacy files: `learning/lesson.json`, `learning/archive/…`, `propositions.jsonl`, `chains.jsonl`, `sources.jsonl`, `attempts.jsonl`, `practice.jsonl`, `graph.svg`, `graph.md` — in `learning/backups/0.3.0-<time>/`. A `manifest.json` is written next to them with the SHA-256 and size of every file, the lesson plan (`id`, source, SHA-256 of the new file) and a list of damaged archive files.
2. Lessons in the temporary directory `learning/.migration-v0.4.0/lessons/`: the active `lesson.json` and every valid `archive/*.json` (a JSON lesson object with a non-empty topic, `schemaVersion` 2 or absent, valid `nodes` and `probes`) become separate lessons. `lesson.id` is preserved when it is a safe id; otherwise, or on a collision, a new UUID is generated (the original id stays in the manifest). An old lesson without `schemaVersion` is converted to `schemaVersion: 2` by the same rules as the 0.3.0 reader.
3. After the staged data is validated, `.migration-v0.4.0/lessons` is atomically renamed to `learning/lessons`, and then the root `learning/lesson.json` is removed. Before that, backup hashes are checked again and the root lesson's contents are compared with the original hash.

A damaged `archive/*.json` does not stop the migration: the file stays in place, and its source and error are recorded in `manifest.json` and in the migration report. A damaged active `lesson.json` stops the migration with a clear error and is never overwritten.

A retry is safe. If the root `lesson.json` and the `lessons/` directory are both missing but `archive/` contains `*.json`, the migration stops with an error: without an active lesson such data is not an empty folder in the 0.3.0 layout, and the root lesson must be restored from the backup. If there is no root, no `lessons/` and no `archive/*.json`, this is an empty folder and the migration does nothing.

If `lessons/` exists without an index, the index is rebuilt from lesson files with a `recovery-…` backup in `learning/backups/`. If the root `lesson.json` is absent and `lessons/index.json` exists with all files indexed, the migration does nothing. If there are unindexed lesson files next to it, they are added to the index with a `recovery-…` backup. If a previous attempt was interrupted after the rename but before the root was removed, it verifies the manifest and hashes and only then finishes removing the root. If hashes differ or no reliable backup exists, the migration stops without changing anything. If the root `lesson.json` changes during migration (for example, a concurrently running 0.3.0 writes it), the removal is skipped.

## Restoring from a backup (roll back to 0.3.0)

Version 0.3.0 only sees the root `learning/lesson.json`, so rolling back means restoring that file and removing `learning/lessons/` from the workspace. The procedure is:

1. Close Harness so no session can write to `learning/`.
2. Find the latest backup via `learning/backups/0.3.0-<time>/manifest.json` (directories without `manifest.json` are remnants of interrupted copying and must not be used; when several complete backups exist, use `migratedFrom.backup` in `lessons/index.json` or the timestamp). Check that the `lesson.json` from this backup is the state you want.
3. Copy `learning/backups/0.3.0-<time>/lesson.json` to `learning/lesson.json`.
4. Move `learning/lessons/` aside (for example, to `learning/lessons.removed/`) without deleting it immediately: it may contain new lessons and changes made after migration.
5. Do not touch `propositions.jsonl`, `chains.jsonl`, `sources.jsonl`, `attempts.jsonl`, `practice.jsonl`, `graph.svg`, `graph.md` or `archive/`: they are shared by both versions. The original `archive/*.json` files stay in place after migration.
6. Start 0.3.0 and check the lesson.

### Returning from 0.3.0 to 0.4.0 after a rollback

Simply moving `learning/lessons/` back is not safe: the root `learning/lesson.json` and `lessons/index.json` would then coexist, and 0.4.0 refuses to read data in that mixed layout.

1. Close Harness.
2. If 0.3.0 did not change the lesson after the rollback (the root `lesson.json` matches the backup), leave the root in place, move `learning/lessons/` back from `lessons.removed/`, and call `migrateLegacy()`: it checks the hash against the manifest and removes the root (status `completed`). Alternatively, remove the root `learning/lesson.json` and restore `learning/lessons/`; the index is already ready.
3. If 0.3.0 saved a new lesson or changed the old one, there is no automatic merge: import the root `lesson.json` separately (as a new lesson or manually), then remove the root. Otherwise `migrateLegacy()` stops on the hash mismatch and removes nothing.

`learning/.migration-v0.4.0/` and `learning/.lock*` are temporary files and should be gone after a successful migration. If a failure left them behind, a repeated migration/repair run safely reuses or removes them.

## Rollback limitations

- **Without a backup, rollback after migration is impossible.** The root `lesson.json` is removed only after `lessons/` has been created successfully; the old `archive/*.json` files remain, but 0.3.0 reads the active lesson only from the root.
- **Running 0.3.0 and 0.4.0 against the same folder at the same time is not supported.** Version 0.3.0 does not use the `learning/.lock` file lock. Close 0.3.0 before migration; otherwise its writes can diverge from the migration (the migration notices the root change and stops, but 0.3.0 still will not see new 0.4.0 lessons).
- **Lessons and changes created in 0.4.0 after migration** (in `learning/lessons/`) are not visible to 0.3.0 and are not included in the backup. On rollback they remain in the deferred `lessons.removed/` directory, but 0.3.0 does not read them.
- **The migration backup is not a substitute for a separate manual backup.** It is created only during migration. After migration, rollback needs exactly this copy (or your own copy of `learning/`).
- **Index recovery for lessons created without `lessons/index.json`** (for example, after a failure between writing the lesson file and the index) is performed by `migrateLegacy()` / `repairLessonIndex()`: before writing the index, a `learning/backups/recovery-<time>/` backup is created. Damaged lesson files are not overwritten — the migration stops with an error.
