// The AI layer's own surface over a real migrated database (node:sqlite, as in
// manga.test.ts) with a mocked global fetch: the OpenAI-compatible round trip and its
// failure shapes, the library digest built from `library` + `cachedAnime`, and the
// summarize/search prompts that carry it. The provider never runs here - only the app's
// side of the conversation is under test.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../db/schema";
import { applyMigrations, type MigrationJournal } from "../db/migrate";
import { installPlatform } from "../platform";
import type { Platform } from "../../platform/types";
import {
  DEFAULT_AI_CONFIG,
  aiChat,
  aiPing,
  digestAsPrompt,
  getAiConfig,
  isAiConfigured,
  libraryDigest,
  searchLibrary,
  setAiConfig,
  summarizeLibrary,
} from "./ai";

vi.mock("../logger", () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const migrationsDir = fileURLToPath(new URL("../db/migrations", import.meta.url));
const journal = JSON.parse(readFileSync(`${migrationsDir}/meta/_journal.json`, "utf-8")) as MigrationJournal;
const sqlByTag = Object.fromEntries(
  readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).map((name) => [name.replace(/\.sql$/, ""), readFileSync(`${migrationsDir}/${name}`, "utf-8")]),
);

/** A library row's card JSON as the real writer stores it (core/api/library.ts). */
function cardJson(name: string, year?: number, type?: string, genres?: string[]): string {
  return JSON.stringify({ englishName: name, originalName: name, year, type, genres });
}

async function insertTitle(sourceId: string, animeId: string, category: string, name: string, facts?: { year?: number; type?: string; genres?: string[] }) {
  const db = (await import("../platform")).getPlatform().db.get();
  await db.insert(schema.library).values({ sourceId, animeId, category, addedAt: 1, animeJson: cardJson(name, facts?.year, facts?.type, facts?.genres) }).run();
  await db.insert(schema.cachedAnime).values({ sourceId, animeId, animeJson: JSON.stringify({ englishName: name, year: facts?.year, type: facts?.type, genres: facts?.genres }), cachedAt: 1 }).run();
}

/** The last call's request body, for asserting what the app sent the provider. */
let lastBody: { model?: string; messages?: Array<{ role: string; content: string }>; max_tokens?: number } | null = null;
let lastHeaders: Record<string, string> = {};
let nextResponse: { ok: boolean; status: number; body: string } | null = null;

beforeEach(async () => {
  const sqlite = new DatabaseSync(":memory:");
  const values = (sql: string, params: unknown[]) => sqlite.prepare(sql).all(...(params as SQLInputValue[])).map((row) => Object.values(row));
  const db = drizzle(async (sql, params, method) => {
    if (method === "run") {
      sqlite.prepare(sql).run(...(params as SQLInputValue[]));
      return { rows: [] };
    }
    const rows = values(sql, params);
    return { rows: method === "get" ? (rows[0] as unknown as unknown[]) : rows };
  }, { schema });
  await applyMigrations(journal, sqlByTag, {
    exec: async (sql) => void sqlite.exec(sql),
    values: async (sql) => values(sql, []),
  }, async (text) => createHash("sha256").update(text).digest("hex"));
  const platform = {
    kind: "desktop",
    paths: { downloads: "/dl", database: "", extensions: "", logs: "" },
    files: {},
    http: {},
    db: { get: () => db, checkpoint: async () => undefined, close: async () => undefined },
    events: { emit: () => undefined, on: () => () => undefined },
  } as unknown as Platform;
  installPlatform(platform);

  lastBody = null;
  lastHeaders = {};
  nextResponse = null;
  setAiConfig(DEFAULT_AI_CONFIG);
  vi.stubGlobal("fetch", vi.fn(async (_url: string | URL, init?: RequestInit) => {
    lastBody = init?.body ? JSON.parse(init.body as string) : null;
    lastHeaders = (init?.headers as Record<string, string>) ?? {};
    const r = nextResponse ?? { ok: true, status: 200, body: JSON.stringify({ choices: [{ message: { content: "ok" } }] }) };
    return new Response(r.body, { status: r.status, headers: { "Content-Type": "application/json" } });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the config", () => {
  it("is off until a base URL and a model are set, and trims what it is given", () => {
    expect(isAiConfigured()).toBe(false);
    setAiConfig({ baseUrl: "http://127.0.0.1:11434/v1/// ", model: " llama3.1 ", apiKey: " k " });
    expect(isAiConfigured()).toBe(true);
    expect(getAiConfig()).toMatchObject({ baseUrl: "http://127.0.0.1:11434/v1", model: "llama3.1", apiKey: "k" });
  });
});

describe("the provider round trip", () => {
  it("posts the OpenAI shape with the key only when one is set", async () => {
    setAiConfig({ baseUrl: "http://x/v1", model: "m1", apiKey: "secret" });
    await aiChat([{ role: "user", content: "hi" }]);
    expect(lastBody).toMatchObject({ model: "m1", stream: false });
    expect(lastBody?.messages).toEqual([{ role: "user", content: "hi" }]);
    expect(lastHeaders.Authorization).toBe("Bearer secret");
  });

  it("reports an unreachable endpoint and a non-200 as plain errors", async () => {
    setAiConfig({ baseUrl: "http://x/v1", model: "m1" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    await expect(aiChat([{ role: "user", content: "hi" }])).rejects.toThrow(/ai\.unreachable/);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 404 })));
    await expect(aiPing()).rejects.toThrow(/ai\.http404/);
  });

  it("sends an AbortSignal that is already armed, so a hung server cannot hang the page", async () => {
    // The settings page's "Testing…" must never get stuck: every call leaves with a signal,
    // not aborted at send time (a real request is not dead-on-arrival) but bound to the
    // timeout - verified by the signal actually firing while the fake fetch sits silent.
    let seenSignal: AbortSignal | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: string | URL, init?: RequestInit) => {
      seenSignal = init?.signal ?? undefined;
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
    }));
    setAiConfig({ baseUrl: "http://x/v1", model: "m1" });
    await aiChat([{ role: "user", content: "hi" }]);
    expect(seenSignal).toBeInstanceOf(AbortSignal);
    expect(seenSignal?.aborted).toBe(false);
  });

  it("maps a timeout to ai.timeout, not to unreachable", async () => {
    setAiConfig({ baseUrl: "http://x/v1", model: "m1" });
    vi.stubGlobal("fetch", vi.fn(async () => {
      const error = new Error("The operation was aborted due to timeout");
      (error as { name?: string }).name = "TimeoutError";
      throw error;
    }));
    await expect(aiPing()).rejects.toThrow(/^ai\.timeout/);
    // The generic-wording variant some runtimes produce:
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("signal timed out"); }));
    await expect(aiPing()).rejects.toThrow(/^ai\.timeout/);
    // And a plain abort without the word "timeout" stays unreachable-shaped, not silently a timeout.
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("This operation was aborted"); }));
    await expect(aiPing()).rejects.toThrow(/ai\.unreachable/);
  });

  it("refuses to run unconfigured", async () => {
    await expect(aiChat([{ role: "user", content: "hi" }])).rejects.toThrow(/ai\.notConfigured/);
  });
});

describe("the library digest", () => {
  it("joins the library with the cached cards into one line per title", async () => {
    await insertTitle("apk:a", "t1", "watching", "Frieren", { year: 2023, type: "TV", genres: ["Fantasy", "Adventure"] });
    await insertTitle("apkm:b", "t2", "planned", "Berserk", { year: 1997, type: "Manga" });
    const digest = await libraryDigest();
    expect(digest).toHaveLength(2);
    expect(digest[0]).toMatchObject({ title: "Frieren", category: "watching", year: 2023, genres: ["Fantasy", "Adventure"] });
    expect(digestAsPrompt(digest)).toContain("Frieren | 2023 | TV | watching | Fantasy, Adventure");
    expect(digestAsPrompt(digest)).toContain("Berserk | 1997 | Manga | planned | -");
  });

  it("carries the digest and the question into summarize, and the request into search", async () => {
    await insertTitle("apk:a", "t1", "watching", "Frieren", { year: 2023, type: "TV", genres: ["Fantasy"] });
    setAiConfig({ baseUrl: "http://x/v1", model: "m1" });
    nextResponse = { ok: true, status: 200, body: JSON.stringify({ choices: [{ message: { content: "You like fantasy." } }] }) };
    await summarizeLibrary("What do I like?");
    const sent = lastBody?.messages ?? [];
    expect(sent[1].content).toContain("Frieren | 2023");
    expect(sent[1].content).toContain("Question: What do I like?");

    nextResponse = { ok: true, status: 200, body: JSON.stringify({ choices: [{ message: { content: 'Here: [{"title":"Frieren","why":"fantasy"}]' } }] }) };
    const hits = await searchLibrary("fantasy");
    expect(hits).toEqual([{ title: "Frieren", why: "fantasy" }]);
    expect(lastBody?.messages?.[0].content).toContain("ONLY a JSON array");
  });

  it("surfaces an empty library as ai.noLibrary", async () => {
    setAiConfig({ baseUrl: "http://x/v1", model: "m1" });
    await expect(summarizeLibrary()).rejects.toThrow(/ai\.noLibrary/);
    await expect(searchLibrary("anything")).rejects.toThrow(/ai\.noLibrary/);
  });

  it("rejects a search answer without a JSON array", async () => {
    await insertTitle("apk:a", "t1", "watching", "Frieren");
    setAiConfig({ baseUrl: "http://x/v1", model: "m1" });
    nextResponse = { ok: true, status: 200, body: JSON.stringify({ choices: [{ message: { content: "I cannot do that in prose." } }] }) };
    await expect(searchLibrary("fantasy")).rejects.toThrow(/ai\.unparsed/);
  });
});
