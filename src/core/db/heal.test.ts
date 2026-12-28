// The regression test for the heal (core/db/heal.ts), against the REAL journal: 0024_chapter_complete
// shipped with a hand-written `when` older than 0023's, so the timestamp rule both migrators use
// skips it on every install that updated from an earlier build - the exact "Sqlite Error: no such
// column: complete" the user's manga:pages hit. Proves the skip happens, then that the heal adds
// the column and backfills, and is a no-op the second time.
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyMigrations, type MigrationJournal } from "./migrate";
import { pendingHealStatements } from "./heal";

const migrationsDir = fileURLToPath(new URL("./migrations", import.meta.url));
const journal = JSON.parse(readFileSync(`${migrationsDir}/meta/_journal.json`, "utf-8")) as MigrationJournal;
const sqlByTag = Object.fromEntries(
  readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).map((name) => [name.replace(/\.sql$/, ""), readFileSync(`${migrationsDir}/${name}`, "utf-8")]),
);

const sha256Hex = async (text: string) => {
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(text).digest("hex");
};

/** A connection over one real in-memory database, the shape applyMigrations and the heal speak. */
function connection(db: DatabaseSync) {
  return {
    exec: async (sql: string) => void db.exec(sql),
    values: async (sql: string) => db.prepare(sql).all().map((row) => Object.values(row)),
    columns: async (table: string) => (db.prepare(`PRAGMA table_info('${table}')`).all() as { name: string }[]).map((row) => row.name),
  };
}

describe("the journal order bug and its heal", () => {
  it("documents it: 0024's hand-edited `when` is older than 0023's, so the journal never delivers it to an updated install", () => {
    const entry23 = journal.entries.find((entry) => entry.tag === "0023_manga_reading");
    const entry24 = journal.entries.find((entry) => entry.tag === "0024_chapter_complete");
    expect(entry24).toBeDefined();
    expect(entry23).toBeDefined();
    expect(entry24!.when).toBeLessThan(entry23!.when); // the bug itself, pinned so it can't hide
  });

  it("applies everything to a fresh database, complete column included", async () => {
    const db = new DatabaseSync(":memory:");
    const conn = connection(db);
    await applyMigrations(journal, sqlByTag, conn, sha256Hex);
    expect(await conn.columns("downloaded_chapters")).toContain("complete");
    expect(pendingHealStatements(() => ["source_id", "complete"])).toHaveLength(0);
  });

  it("end to end: a 0023-era database gets the column from the heal, not from the journal", async () => {
    const db = new DatabaseSync(":memory:");
    const conn = connection(db);
    // Rebuild the 0023-era state: everything except 0024, whose SQL is what adds `complete`.
    const upTo23 = { ...journal, entries: journal.entries.filter((entry) => entry.idx <= 23) };
    await applyMigrations(upTo23, sqlByTag, conn, sha256Hex);
    const before = await conn.columns("downloaded_chapters");
    expect(before).not.toContain("complete");

    // The full journal on top of that state applies exactly the entries NEWER than 0023 (0025
    // chapter_dir) and still skips 0024, whose `when` is older: the user's install, exactly.
    // `complete` comes from no journal entry - only the heal adds it. A pre-flag row sits in the
    // table - a chapter the pre-flag version downloaded, always shown as finished, and 0024's own
    // backfill keeps it one.
    db.exec("INSERT INTO downloaded_chapters (source_id, manga_id, chapter_id, chapter_number, chapter_title, page_count, file_size_bytes, downloaded_at) VALUES ('s', 'm', 'c', '1', 'Chapter 1', 10, 1000, 1)");
    const applied = await applyMigrations(journal, sqlByTag, conn, sha256Hex);
    expect(applied).toBe(1); // 0024 skipped, 0025 applied - the journal-order bug, still visible
    expect(await conn.columns("downloaded_chapters")).toContain("chapter_dir");
    expect(await conn.columns("downloaded_chapters")).not.toContain("complete");

    // The heal: what both platforms run at every DB open, after their journal migrations.
    const heals = pendingHealStatements(() => before);
    expect(heals).toHaveLength(1);
    expect(heals[0].label).toBe("downloaded_chapters.complete");
    for (const statement of heals[0].statements) db.exec(statement);

    const after = await conn.columns("downloaded_chapters");
    expect(after).toContain("complete");
    expect((db.prepare("SELECT complete FROM downloaded_chapters").all() as { complete: number }[])[0].complete).toBe(1);
    // The SELECT manga:pages makes (drizzle selects every column) now parses, and healing again
    // changes nothing.
    expect(db.prepare("SELECT source_id, manga_id, chapter_id, chapter_number, chapter_title, page_count, file_size_bytes, downloaded_at, complete FROM downloaded_chapters").all()).toHaveLength(1);
    expect(pendingHealStatements(() => after)).toHaveLength(0);
  });
});
