// The self-repair that runs after the migrations at every database open.
//
// Why it exists: migration 0024 (downloaded_chapters.complete) shipped in the journal with a
// hand-written `when` OLDER than 0023's real timestamp, and both migrators - drizzle's own on
// desktop, core/db/migrate.ts on Android - apply only entries newer than the last applied one.
// Every install that updated from a pre-0024 build therefore silently skipped 0024: the column
// never existed there, and every manga-downloads listing and the reader's offline path died on
// "no such column: complete" (fresh installs were fine, which is why fresh-profile checks never
// saw it).
//
// The journal itself must NOT be rewritten: bumping 0024's `when` would re-run it on installs
// that DID apply it - a duplicate-column error at boot. So instead this heal checks, idempotently,
// for what a known-skipped entry would have created, and adds it with the entry's own semantics.
//
// Rules for future entries here:
// - add one block per known-skipped migration, keyed on what its absence looks like; never
//   remove a block (an install can be any number of versions behind);
// - a fresh install (the column already there) and a not-yet-migrated database (the table
//   itself missing) must both answer "nothing to do";
// - the heal must never throw: callers wrap it, but design for it - a broken heal must not be
//   able to take every DB-backed call down with it.

/** The column names of `downloaded_chapters`, as PRAGMA table_info reports them (a plain
 *  `SELECT name FROM pragma_table_info(...)` works on every driver - better-sqlite3, the
 *  Android bridge, node:sqlite). Empty when the table does not exist yet. */
export type DownloadedChaptersColumns = string[];

/** What 0024_chapter_complete would have created, for installs that silently skipped it.
 *  Its own backfill semantics: rows written before the flag existed were shown as finished
 *  downloads and stay ones (a partial one can be deleted and re-downloaded). */
export function pendingHealStatements(columns: DownloadedChaptersColumns): string[] {
  // The table not existing yet means the migrations have not run - they own it, not the heal.
  if (columns.length === 0) return [];
  if (columns.includes("complete")) return [];
  return [
    "ALTER TABLE `downloaded_chapters` ADD COLUMN `complete` integer NOT NULL DEFAULT 0",
    "UPDATE `downloaded_chapters` SET `complete` = 1",
  ];
}
