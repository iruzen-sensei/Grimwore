// Idempotent schema heals, run at every DB open after the journal migrations.
//
// The migration journal decides "already applied" by timestamp alone (drizzle's rule, mirrored by
// core/db/migrate.ts: an entry runs only when its `when` is newer than the last applied one). The
// hand-written 0024_chapter_complete entry shipped with a `when` OLDER than 0023's real timestamp,
// so every install that updated from an earlier build silently skipped it - the `complete` column
// manga:pages selects was never created ("Sqlite Error: no such column: complete"), while fresh
// installs (which apply everything to an empty DB) were fine. A PRAGMA check cannot be skipped by
// a journal, and each heal only runs what is really missing, so this is safe at every install
// state. New columns join COLUMN_HEALS, and every statement list must be safe to run twice.

interface ColumnHeal {
  /** The log label: table.column. */
  label: string;
  table: string;
  column: string;
  statements: string[];
}

const COLUMN_HEALS: ColumnHeal[] = [
  {
    // Mirrors 0024_chapter_complete.sql exactly: rows written before the flag existed were shown
    // as finished downloads, and they stay finished ones.
    label: "downloaded_chapters.complete",
    table: "downloaded_chapters",
    column: "complete",
    statements: [
      "ALTER TABLE `downloaded_chapters` ADD COLUMN `complete` integer NOT NULL DEFAULT 0",
      "UPDATE `downloaded_chapters` SET `complete` = 1",
    ],
  },
];

/** The heals a table's current column names leave to do - for drivers that answer PRAGMA on the
 *  spot (desktop's better-sqlite3, opened synchronously in main/db/index.ts). */
export function pendingHealStatements(columnsOf: (table: string) => string[]): Array<{ label: string; statements: string[] }> {
  return COLUMN_HEALS.filter((heal) => !columnsOf(heal.table).includes(heal.column)).map(({ label, statements }) => ({ label, statements }));
}

/** The heals over a proxy-style connection (Android's HibikiDb): one PRAGMA and the statements,
 *  awaited. Returns the labels it healed, for the log. */
export interface HealConnection {
  columns(table: string): Promise<string[]>;
  exec(sql: string): Promise<void>;
}

export async function healSchema(connection: HealConnection): Promise<string[]> {
  const healed: string[] = [];
  for (const heal of COLUMN_HEALS) {
    const columns = await connection.columns(heal.table);
    if (columns.includes(heal.column)) continue;
    for (const statement of heal.statements) await connection.exec(statement);
    healed.push(heal.label);
  }
  return healed;
}
