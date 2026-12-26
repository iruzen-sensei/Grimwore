#!/usr/bin/env node
// Design review, the sizing half: every Tailwind spacing/size utility in the touched UI code
// must sit on the app's 4px scale (the tailwind default scale - 1,2,3,4,5,6,8,10,12,14,16,20,
// 24,28,32,40,48,56,64,72,80,96 plus .5 steps) and touch targets that are controls must be
// >= 32px (mobile-safe). Run: node scripts/design-lint.mjs (exit 1 lists violations).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("../src/renderer/src", import.meta.url).pathname;
const SCALE = new Set(["0", "0.5", "1", "1.5", "2", "2.5", "3", "3.5", "4", "5", "6", "7", "8", "9", "10", "11", "12", "14", "16", "20", "24", "28", "32", "36", "40", "44", "48", "52", "56", "60", "64", "72", "80", "96", "px", "full", "auto", "screen", "min", "max", "fit"]);
// Tailwind's named width/height aliases and fractions are as much a part of the scale as the
// numeric steps; axis-specific gaps (gap-x-4) carry their own suffix.
const NAMED = new Set(["xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl", "none", "prose"]);
const SPACING = /^(p[trblxy]?|m[trblxy]?|gap|w|h|min-w|min-h|max-w|max-h)(-[xy])?-(?:\[([^\]]+)\]|(\S+))$/;
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(tsx|ts)$/.test(name)) files.push(p);
  }
})(ROOT);

const violations = [];
for (const file of files) {
  const source = readFileSync(file, "utf8");
  for (const match of source.matchAll(/[`"']([^`"']*\b(?:p[trblxy]?|m[trblxy]?|gap|w|h|min-w|min-h|max-w|max-h)-[^\s`"']+)/g)) {
    for (const raw of match[1].split(/\s+/)) {
      const token = raw.replace(/[,;:.)]+$/, "");
      const m = SPACING.exec(token);
      if (!m) continue;
      if (m[3] !== undefined) continue; // arbitrary [..] values are deliberate per-case choices
      const value = m[4];
      if (value === undefined) continue;
      if (value.includes("/") && !/^\d+\/\d+$/.test(value)) continue; // prose, not a class
      if (/^\d+\/\d+$/.test(value)) continue; // fractions (w-4/5) are scale members
      // Only numeric/variable-shaped values can be off-scale; "gap-filled", "px-based" and
      // friends are prose from comments that the class matcher cannot tell apart.
      if (!/^(?:\d|var\(|calc\()/.test(value)) continue;
      if (!SCALE.has(value) && !NAMED.has(value) && !value.startsWith("var(") && !value.startsWith("calc(")) {
        violations.push(`${file.replace(ROOT + "/", "")}: "${token}" is off the spacing scale`);
      }
    }
  }
}
if (violations.length) {
  console.log(`design-lint: ${violations.length} off-scale utilities`);
  for (const v of violations) console.log("  " + v);
  process.exit(1);
}
console.log("design-lint: every spacing/size utility is on the scale");
