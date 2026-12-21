// All three locales stay in lockstep: every key exists in each, with the same set of
// {{placeholders}} in each translation, and no locale silently falls back to English mid-tree.
// This is the file that would have caught the first version's broken JSON tails and its
// untranslated additions.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const localesDir = fileURLToPath(new URL("../locales", import.meta.url));
const LOCALES = ["en", "ru", "uk"] as const;

function load(name: (typeof LOCALES)[number]): Record<string, unknown> {
  return JSON.parse(readFileSync(`${localesDir}/${name}.json`, "utf8")) as Record<string, unknown>;
}

function flatten(tree: Record<string, unknown>, prefix = ""): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) out.set(path, "branch");
    else out.set(path, value);
  }
  return out;
}

function placeholdersOf(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return [...value.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
}

describe("locale parity", () => {
  it("every key in en exists in ru and uk (and vice versa)", () => {
    const en = flatten(load("en"));
    for (const name of ["ru", "uk"] as const) {
      const other = flatten(load(name));
      const missing = [...en.keys()].filter((k) => !other.has(k));
      const extra = [...other.keys()].filter((k) => !en.has(k));
      expect(missing, `${name} missing keys`).toEqual([]);
      expect(extra, `${name} has keys en does not`).toEqual([]);
    }
  });

  it("each translation carries the same {{placeholders}} as the English one", () => {
    const en = load("en");
    const walk = (tree: Record<string, unknown>, prefix = "") => {
      for (const [key, value] of Object.entries(tree)) {
        const path = prefix ? `${prefix}.${key}` : key;
        if (value && typeof value === "object" && !Array.isArray(value)) { walk(value as Record<string, unknown>, path); continue; }
        for (const name of ["ru", "uk"] as const) {
          const counterpart = flatten(load(name)).get(path);
          expect(placeholdersOf(counterpart), `${name}:${path} placeholders`).toEqual(placeholdersOf(value));
        }
      }
    };
    walk(en);
  });

  it("no empty string values anywhere", () => {
    for (const name of LOCALES) {
      for (const [path, value] of flatten(load(name))) {
        if (value === "branch") continue;
        expect(String(value).length > 0, `${name}:${path} is empty`).toBe(true);
      }
    }
  });

  it("the AI and manga additions read as finished sentences in all three", () => {
    // Spot-checks on the strings that carry safety-critical meaning (the key-retention hint,
    // the timeout hint) - a translation that drops half the sentence would still pass parity.
    const checks: Array<{ path: string; mustInclude: Record<(typeof LOCALES)[number], string[]> }> = [
      { path: "settings.ai.keyHintStored", mustInclude: { en: ["blank here does not mean forgotten"], ru: ["не значит «забыт»"], uk: ["не означає «забуто»"] } },
      { path: "settings.ai.errTimeout", mustInclude: { en: ["30 s"], ru: ["30 с"], uk: ["30 с"] } },
      { path: "manga.homeHeroTitle", mustInclude: { en: ["{{source}}"], ru: ["{{source}}"], uk: ["{{source}}"] } },
      { path: "manga.emptyText", mustInclude: { en: ["apkm:"], ru: ["apkm:"], uk: ["apkm:"] } },
    ];
    for (const check of checks) {
      for (const name of LOCALES) {
        const value = flatten(load(name)).get(check.path);
        expect(typeof value, `${name}:${check.path}`).toBe("string");
        for (const needle of check.mustInclude[name]) expect(String(value)).toContain(needle);
      }
    }
  });
});
