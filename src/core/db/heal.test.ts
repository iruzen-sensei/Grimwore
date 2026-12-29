// The journal-order bug, pinned by reproducing the exact install it broke: 0024_chapter_complete
// shipped with a hand-written `when` (1769500000000) OLDER than 0023's real timestamp
// (1797774146539), and both migrators apply only entries newer than the last applied one - so
// every install updated from the 0023 era silently skipped 0024 and never got the `complete`
// column (fresh installs were fine, which is why fresh-profile checks never saw it). The heal
// that repairs such installs lives in heal.ts; this file proves the bug and the repair.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyMigrations, type MigrationConnection, type MigrationJournal } from "./migrate";
import { pendingHealStatements } from "./heal";

const migrationsDir = fileURLToPath(new URL("./migrations", import.meta.url));
const journal = JSON.parse(readFileSync(`${migrationsDir}/meta/_journal.json`, "utf8")) as MigrationJournal;
const sqlByTag = Object.fromEntries(
  readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).map((name) => [name.replace(/\.sql$/, ""), readFileSync(`${migrationsDir}/${name}`, "utf8")]),
);

const hash = async (text: string) => createHash("sha256").update(text).digest("hex");

function openDb() {
  const sqlite = new DatabaseSync(":memory:");
  const values = (sql: string, params: unknown[]) =>
    sqlite.prepare(sql).all(...(params as SQLInputValue[])).map((row) => Object.values(row));
  const connection: MigrationConnection = {
    exec: async (sql) => void sqlite.exec(sql),
    values: async (sql) => values(sql, []),
  };
  // pragma_table_info as a table-valued function keeps this a plain SELECT on every driver.
  const columns = () =>
    sqlite.prepare("SELECT name FROM pragma_table_info('downloaded_chapters')").all().map((row) => String(row.name));
  return { sqlite, connection, columns };
}

/** An install whose last applied migration is 0023's - the app version a real update came from. */
async function installAt0023Era(connection: MigrationConnection) {
  const upTo0023 = { ...journal, entries: journal.entries.filter((entry) => entry.idx <= 23) };
  await applyMigrations(upTo0023, sqlByTag, connection, hash);
}

/** One chapter row as the 0023-era app wrote them: no complete column existed yet. */
const ERA_ROW =
  "INSERT INTO downloaded_chapters (source_id, manga_id, chapter_id, chapter_number, chapter_title, page_count, file_size_bytes, downloaded_at) " +
  "VALUES ('apkm:1', 'm1', 'c1', '1', 'Chapter 1', 20, 2048, 1797774146539)";

describe("the 0024 journal-order bug and its heal", () => {
  it("an update from the 0023 era skips 0024 - the bug, reproduced", async () => {
    const { sqlite, connection, columns } = openDb();
    await installAt0023Era(connection);
    sqlite.exec(ERA_ROW);
    // The update to the current app: the full journal runs against the carried-over database.
    const applied = await applyMigrations(journal, sqlByTag, connection, hash);
    // Only the genuinely-newer entry applies; 0024 - whose `when` is older than the last
    // applied entry's - is silently skipped, on both platforms' migrators.
    expect(applied).toBe(1);
    expect(columns()).not.toContain("complete");
  });

  it("the heal adds 0024's column with its semantics, and a second heal does nothing", async () => {
    const { sqlite, connection, columns } = openDb();
    await installAt0023Era(connection);
    sqlite.exec(ERA_ROW);
    await applyMigrations(journal, sqlByTag, connection, hash);

    const statements = pendingHealStatements(columns());
    expect(statements.length).toBeGreaterThan(0);
    for (const statement of statements) sqlite.exec(statement);

    expect(columns()).toContain("complete");
    // 0024's own backfill: rows from before the flag existed stay finished downloads.
    const row = sqlite.prepare("SELECT complete FROM downloaded_chapters").get() as { complete: number };
    expect(row.complete).toBe(1);
    // Idempotent: a heal that runs again (every boot) finds nothing left to do.
    expect(pendingHealStatements(columns())).toEqual([]);
  });

  it("a fresh install - 0024 applied normally - needs no heal", async () => {
    const { connection, columns } = openDb();
    await applyMigrations(journal, sqlByTag, connection, hash);
    expect(pendingHealStatements(columns())).toEqual([]);
  });

  it("a database whose table does not exist yet is left to the migrations", async () => {
    // PRAGMA on a missing table answers no rows; the heal must not create half a table.
    const { connection } = openDb();
    expect(await connection.values("SELECT name FROM pragma_table_info('downloaded_chapters')")).toEqual([]);
    expect(pendingHealStatements([])).toEqual([]);
  });
});
