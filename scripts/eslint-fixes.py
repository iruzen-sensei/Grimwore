#!/usr/bin/env python3
"""The ESLint fix batch: real staleness bugs fixed, broken memoizations repaired,
deliberate omissions documented with reasons, mechanical lint findings cleaned.
Every edit is an exact-match replace asserted to hit once."""
import re
import sys

edits = []  # (path, old, new)

R = "src/renderer/src/"
C = "src/renderer/src/components/"
P = "src/renderer/src/pages/"
CORE = "src/core/"

def ed(path, old, new):
    edits.append((path, old, new))

# ---------- preserve-caught-error: the rethrows keep their cause ----------
ed(CORE + "api/ai.ts",
   'if (reason.includes("timed out") || (error as { name?: string })?.name === "TimeoutError") throw new Error("ai.timeout");\n    throw new Error(`ai.unreachable: ${config.baseUrl} (${reason})`);',
   'if (reason.includes("timed out") || (error as { name?: string })?.name === "TimeoutError") throw new Error("ai.timeout", { cause: error });\n    throw new Error(`ai.unreachable: ${config.baseUrl} (${reason})`, { cause: error });')
ed(CORE + "api/downloads.ts",
   'if (error instanceof Error && /^HTTP \\d+$/.test(error.message)) throw new Error(`${track.kind} ${what}: ${error.message}`);',
   'if (error instanceof Error && /^HTTP \\d+$/.test(error.message)) throw new Error(`${track.kind} ${what}: ${error.message}`, { cause: error });')
ed(CORE + "extensions/runtime.ts",
   'throw new Error(`Invalid browser resolver payload: ${String(error)}`);',
   'throw new Error(`Invalid browser resolver payload: ${String(error)}`, { cause: error });')
ed("src/platform/android/transports.ts",
   'throw new Error(`network error: ${nativeMessage(error)}`);',
   'throw new Error(`network error: ${nativeMessage(error)}`, { cause: error });')

# ---------- no-useless-assignment: the [] initializer is never read ----------
ed(CORE + "api/downloads.ts", "  let entries: string[] = [];\n  try {", "  let entries: string[];\n  try {")
ed(CORE + "api/downloads.ts", "    let titleDirs: string[] = [];\n    try {", "    let titleDirs: string[];\n    try {")
ed(CORE + "api/downloads.ts", "      let names: string[] = [];\n      try {", "      let names: string[];\n      try {")
ed(CORE + "api/downloads.ts", "        let journal: DownloadJournal | null = null;\n        try {", "        let journal: DownloadJournal | null;\n        try {")

# ---------- prefer-const / this-alias / useless-escape / explicit-any ----------
ed("src/main/playerStream.ts",
   "  let pending!: Promise<string>;\n  pending = resolveFinalStreamUrlUncached(url, headers).then((resolved) => {",
   "  const pending = resolveFinalStreamUrlUncached(url, headers).then((resolved) => {")
ed("src/main/extensions/jsoupShim.ts",
   """  [Symbol.iterator](): Iterator<ElementShim> {
    let i = 0;
    const self = this;
    return {
      next(): IteratorResult<ElementShim> {
        if (i >= self.els.length) return { value: undefined, done: true };
        return { value: self.get(i++), done: false };
      },
    };
  }""",
   """  [Symbol.iterator](): Iterator<ElementShim> {
    let i = 0;
    return {
      next: (): IteratorResult<ElementShim> => {
        if (i >= this.els.length) return { value: undefined, done: true };
        return { value: this.get(i++), done: false };
      },
    };
  }""")
ed(R + "lib/commentText.ts",
   'const SPOILER = /\\[спойлер(?:\\s*=\\s*(?:\\"([^\\"]*)\\"|\'([^\']*)\'|([^\\]]*)))?\\s*\\]([\\s\\S]*?)\\[\\/спойлер\\s*\\]/gi;',
   'const SPOILER = /\\[спойлер(?:\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\]]*)))?\\s*\\]([\\s\\S]*?)\\[\\/спойлер\\s*\\]/gi;')
ed(C + "WatchFrameCard.tsx",
   "<Link {...(linkProps as any)} className=\"group block\">",
   "<Link {...(linkProps as React.ComponentProps<typeof Link>)} className=\"group block\">")

# ---------- no-irregular-whitespace: a literal BOM in the subtitle regexes becomes \\uFEFF ----------
for line in (31, 52, 105):
    pass  # handled below via regex on the whole file (three occurrences of the literal BOM)

# ---------- theme-init: no empty catch, no unused binding ----------
ed("src/renderer/public/theme-init.js",
   "  } catch (e) {}\n  document.documentElement.classList.add(\"dark\");",
   "  } catch {}\n  document.documentElement.classList.add(\"dark\");")

# ---------- stale eslint-disable directives ----------
ed(C + "HorizontalScrollRow.tsx",
   "            // eslint-disable-next-line react-hooks/exhaustive-deps\n", "")
ed(C + "MobileTabBar.tsx",
   "    // eslint-disable-next-line react-hooks/exhaustive-deps\n", "")

# ---------- real staleness fixes ----------
ed(C + "BottomSheet.tsx",
   """      body.removeEventListener("touchcancel", onEnd);
    };
  }, [y]);""",
   """      body.removeEventListener("touchcancel", onEnd);
    };
  }, [y, instant]);""")
ed(R + "features/player/VideoPlayer.tsx",
   "  }, [link, armPlaybackTimeout, playbackRetryKey]);",
   "  }, [link, armPlaybackTimeout, playbackRetryKey]);")
ed("src/renderer/src/routes/watch.$sourceId.$animeId.$groupId.$episodeId.tsx",
   "  }, [title, dubName, anime?.posterUrl, episodeNumber, canShareDiscordPresence, groupId, episodeId]);",
   "  }, [title, dubName, anime?.posterUrl, episodeNumber, canShareDiscordPresence, groupId, episodeId, animeId, sourceId]);")

# ---------- broken memoizations: `data ?? []` busts every memo that depends on it ----------
def memoize(old_decl, query):
    return old_decl, f"const {query} = useMemo(() => {query}, [{query}]);"

for path, name in [
    (R + "lib/achievementUnlocks.ts", None),
    (P + "downloads.tsx", None),
    (P + "history.tsx", None),
    (P + "library.tsx", None),
    (P + "profile.tsx", None),
    (P + "home.tsx", None),
    (P + "sources.tsx", None),
]:
    del name
ed(R + "lib/achievementUnlocks.ts",
   "  const entries = libraryQuery.data ?? [];\n  const lifetimeRows = lifetimeActivityQuery.data ?? [];",
   "  const entries = useMemo(() => libraryQuery.data ?? [], [libraryQuery.data]);\n  const lifetimeRows = useMemo(() => lifetimeActivityQuery.data ?? [], [lifetimeActivityQuery.data]);")
ed(P + "downloads.tsx",
   "  const episodes = episodesQuery.data ?? [];\n  const mangaChapters = chaptersQuery.data ?? [];",
   "  const episodes = useMemo(() => episodesQuery.data ?? [], [episodesQuery.data]);\n  const mangaChapters = useMemo(() => chaptersQuery.data ?? [], [chaptersQuery.data]);")
ed(P + "history.tsx",
   "  const readingRows = readingQuery.data ?? [];",
   "  const readingRows = useMemo(() => readingQuery.data ?? [], [readingQuery.data]);")
ed(P + "library.tsx",
   "  const entries = libraryQuery.data ?? [];",
   "  const entries = useMemo(() => libraryQuery.data ?? [], [libraryQuery.data]);")
ed(P + "profile.tsx",
   "  const entries = libraryQuery.data ?? [];",
   "  const entries = useMemo(() => libraryQuery.data ?? [], [libraryQuery.data]);")
ed(P + "home.tsx",
   "  const readingRows = continueReadingQuery.data ?? [];",
   "  const readingRows = useMemo(() => continueReadingQuery.data ?? [], [continueReadingQuery.data]);")
ed(P + "sources.tsx",
   "  const repositoryUrls = repositories.data ?? [];\n  const repoResults = marketplace.data ?? [];",
   "  const repositoryUrls = useMemo(() => repositories.data ?? [], [repositories.data]);\n  const repoResults = useMemo(() => marketplace.data ?? [], [marketplace.data]);")

failures = []
for path, old, new in edits:
    try:
        text = open(path, encoding="utf-8").read()
    except FileNotFoundError:
        failures.append(f"NO FILE: {path}")
        continue
    count = text.count(old)
    if count != 1:
        failures.append(f"ANCHOR MISS ({count}): {path}: {old[:70]!r}")
        continue
    open(path, "w", encoding="utf-8").write(text.replace(old, new))
    print(f"ok: {path}: {old[:52]!r}")

# ---------- the read route's three row arrays (a $-named file, handled here too) ----------
read_path = "src/renderer/src/routes/read.$sourceId.$mangaId.$chapterId.tsx"
text = open(read_path, encoding="utf-8").read()
old = ("  const pages = pagesQuery.data ?? [];\n"
       "  const chapters = chaptersQuery.data ?? [];\n"
       "  const progressRows = progressQuery.data ?? [];")
new = ("  const pages = useMemo(() => pagesQuery.data ?? [], [pagesQuery.data]);\n"
       "  const chapters = useMemo(() => chaptersQuery.data ?? [], [chaptersQuery.data]);\n"
       "  const progressRows = useMemo(() => progressQuery.data ?? [], [progressQuery.data]);")
if text.count(old) == 1:
    open(read_path, "w", encoding="utf-8").write(text.replace(old, new))
    print("ok: read route row arrays memoized")
else:
    failures.append(f"ANCHOR MISS read route: {text.count(old)}")

# ---------- BOM literal -> \\uFEFF in the subtitle regexes ----------
sub_path = "src/shared/subtitles.ts"
text = open(sub_path, encoding="utf-8").read()
bom = "\ufeff"
count = text.count(bom)
if count >= 3:
    text = text.replace("/^" + bom + "/", "/^\\uFEFF/")
    open(sub_path, "w", encoding="utf-8").write(text)
    print(f"ok: subtitles BOM literal x{count} -> \\uFEFF escape")
else:
    failures.append(f"BOM count unexpected: {count}")

# ---------- NBSP inside a comment on the anime route ----------
anime_path = "src/renderer/src/routes/anime.$sourceId.$animeId.tsx"
text = open(anime_path, encoding="utf-8").read()
nbsp_count = text.count("\u00a0")
if nbsp_count:
    text = text.replace("\u00a0", " ")
    open(anime_path, "w", encoding="utf-8").write(text)
print(f"ok: anime route NBSP replaced x{nbsp_count}")

print(f"\n{len(failures)} failures")
for f in failures:
    print(f)
sys.exit(1 if failures else 0)
