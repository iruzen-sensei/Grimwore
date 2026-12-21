// All three locales stay in lockstep: every key exists in each, with the same set of
// {{placeholders}} in each translation, and no locale silently falls back to English mid-tree.
// This is the file that would have caught the first version's broken JSON tails and its
// untranslated additions.
//
// The locale files are loaded as JSON modules (not via node:fs): the renderer suite runs
// through vite-electron-renderer, whose fs shim needs CommonJS `require` and dies on CI's
// Node - a plain import keeps this file in the same module world as everything else it tests.
import { beforeAll, describe, expect, it } from "vitest";

const LOCALES = ["en", "ru", "uk"] as const;
type LocaleTree = Record<string, unknown>;

const trees = new Map<(typeof LOCALES)[number], LocaleTree>();
const flat = new Map<(typeof LOCALES)[number], Map<string, unknown>>();

async function treeOf(name: (typeof LOCALES)[number]): Promise<LocaleTree> {
  if (!trees.has(name)) {
    trees.set(name, (await import(`../locales/${name}.json`)) as unknown as LocaleTree);
    flat.set(name, flatten(trees.get(name)!));
  }
  return trees.get(name)!;
}

beforeAll(async () => {
  await Promise.all(LOCALES.map((name) => treeOf(name)));
});

function flatten(tree: LocaleTree, prefix = ""): Map<string, unknown> {
  // Recursive: a nested object's own leaves appear as "a.b.leaf" keys, so parity is checked at
  // every depth, not only the top level.
  const out = new Map<string, unknown>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      out.set(path, "branch");
      for (const [nested, leaf] of flatten(value as LocaleTree, path)) out.set(nested, leaf);
    } else out.set(path, value);
  }
  return out;
}

function placeholdersOf(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return [...value.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
}

// i18next plural forms: Slavic locales carry _few/_many (and sometimes _other) beside the
// English-shaped base key - ru/uk legitimately have these where en has none. They are variants
// of a key the base locale must already have, not extra keys of their own.
const PLURAL_SUFFIXES = ["_few", "_many", "_other", "_one", "_two"];
function baseKeyOf(path: string): string {
  const suffix = PLURAL_SUFFIXES.find((s) => path.endsWith(s));
  return suffix ? path.slice(0, -suffix.length) : path;
}

describe("locale parity", () => {
  it("every key in en exists in ru and uk (and vice versa, modulo plural forms)", () => {
    // Both sides reduce to their base-key set: en's plurals live as base_one/base_other while
    // ru/uk split the same base into _few/_many, so "episodes_few" (ru) and "episodes_other"
    // (en) both collapse to "episodes" and the sets are compared collapsed - a key that exists
    // in one locale under ANY plural form of its base counts as present in the other.
    const collapse = (keys: Iterable<string>): Set<string> => new Set([...keys].map(baseKeyOf));
    const enBases = collapse(flat.get("en")!.keys());
    for (const name of ["ru", "uk"] as const) {
      const other = flat.get(name)!;
      const otherBases = collapse(other.keys());
      const missing = [...enBases].filter((k) => !otherBases.has(k));
      const extra = [...otherBases].filter((k) => !enBases.has(k));
      expect(missing, `${name} missing keys`).toEqual([]);
      expect(extra, `${name} has keys en does not (beyond plural forms)`).toEqual([]);
    }
  });

  it("each translation carries the same {{placeholders}} as the English one", () => {
    const en = flat.get("en")!;
    for (const [path, value] of en) {
      if (value === "branch") continue;
      for (const name of ["ru", "uk"] as const) {
        expect(placeholdersOf(flat.get(name)!.get(path)), `${name}:${path} placeholders`).toEqual(placeholdersOf(value));
      }
    }
  });

  it("no empty string values anywhere", () => {
    for (const name of LOCALES) {
      for (const [path, value] of flat.get(name)!) {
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
        const value = flat.get(name)!.get(check.path);
        expect(typeof value, `${name}:${check.path}`).toBe("string");
        for (const needle of check.mustInclude[name]) expect(String(value)).toContain(needle);
      }
    }
  });
});
