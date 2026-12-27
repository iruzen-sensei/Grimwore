#!/usr/bin/env python3
"""Round 3: the episode chip gets the same shape as the chapter card - the link is an
overlay on a plain container, so the pause button and the progress affordances are no
longer interactive-inside-interactive (button inside the whole-card <a>)."""
import sys

P = "src/renderer/src/routes/anime.$sourceId.$animeId.tsx"

patches = [
    ("""  // Both the pause button (below) and the context menu's "cancel" item are nested inside the
  // whole-card <Link> - without stopping the click here it'd also fire the Link's own navigation
  // to the watch page underneath whatever was actually clicked.
  const onTogglePause = (e: React.MouseEvent) => {""",
     """  // The pause button sits beside the card's link overlay (it used to be nested inside the
  // link - an interactive inside an interactive); stopping the click still keeps the context
  // menu trigger out of it.
  const onTogglePause = (e: React.MouseEvent) => {""", 1),
    ("""      <ContextMenu.Trigger asChild>
        <Link
          to="/watch/$sourceId/$animeId/$groupId/$episodeId"
          params={{ sourceId, animeId, groupId, episodeId: episode.id }}
          className={cn(
            "group relative flex overflow-hidden rounded-xl border transition-colors",
            view === "tiles" ? "h-[76px] flex-col items-center justify-center px-2 text-center" : "h-[62px] items-center gap-3.5 px-3.5",
            isNext ? "border-accent/70 bg-accent/[.09]" : watched ? "border-border bg-text/[.02] opacity-60 hover:opacity-100" : "border-border bg-text/[.04] hover:border-accent/40 hover:bg-text/[.07]",
          )}
        >""",
     """      <ContextMenu.Trigger asChild>
        {/* The row is a plain container with the link spread over it (the same shape as the
            manga chapter card): the pause button then sits beside the link, not inside it. */}
        <div
          className={cn(
            "group relative flex overflow-hidden rounded-xl border transition-colors",
            view === "tiles" ? "h-[76px] flex-col items-center justify-center px-2 text-center" : "h-[62px] items-center gap-3.5 px-3.5",
            isNext ? "border-accent/70 bg-accent/[.09]" : watched ? "border-border bg-text/[.02] opacity-60 hover:opacity-100" : "border-border bg-text/[.04] hover:border-accent/40 hover:bg-text/[.07]",
          )}
        >
          <Link
            to="/watch/$sourceId/$animeId/$groupId/$episodeId"
            params={{ sourceId, animeId, groupId, episodeId: episode.id }}
            aria-label={subtitle ?? t("detail.episodeFallback", { number: episode.number })}
            className="absolute inset-0 z-0 rounded-xl"
          />""", 1),
    ("""<span className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-base font-bold tabular-nums transition-colors""",
     """<span className={cn("pointer-events-none flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-base font-bold tabular-nums transition-colors""", 1),
    ("""<span className="relative flex h-9 w-full items-center justify-center">""",
     """<span className="pointer-events-none relative flex h-9 w-full items-center justify-center">""", 1),
    ("""<span className="flex min-w-0 flex-1 flex-col text-left">""",
     """<span className="pointer-events-none flex min-w-0 flex-1 flex-col text-left">""", 1),
    ("""              "flex items-center gap-1.5 transition-transform duration-200",""",
     """              "relative z-10 flex items-center gap-1.5 transition-transform duration-200",""", 1),
    ("""<Heart className="absolute left-1.5 top-1.5 h-3 w-3 shrink-0 fill-rose-400 text-rose-400" strokeWidth={0} />""",
     """<Heart className="pointer-events-none absolute left-1.5 top-1.5 h-3 w-3 shrink-0 fill-rose-400 text-rose-400" strokeWidth={0} />""", 1),
    ("""className="flex h-4 w-4 items-center justify-center rounded-full bg-accent/15 text-accent-text transition-colors hover:bg-accent/25\"""",
     """className="pointer-events-auto flex h-4 w-4 items-center justify-center rounded-full bg-accent/15 text-accent-text transition-colors hover:bg-accent/25\"""", 1),
    ("""<span className="absolute right-3.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-accent text-accent-fg opacity-0 transition-opacity duration-200 group-hover:opacity-100">""",
     """<span className="pointer-events-none absolute right-3.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-accent text-accent-fg opacity-0 transition-opacity duration-200 group-hover:opacity-100">""", 1),
    ("""<div className="absolute inset-x-0 bottom-0 h-[3px] bg-text/10">""",
     """<div className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-text/10">""", 2),
    ("""        </Link>
      </ContextMenu.Trigger>""",
     """        </div>
      </ContextMenu.Trigger>""", 1),
]

text = open(P, encoding="utf-8").read()
failures = []
for old, new, expect in patches:
    count = text.count(old)
    if count != expect:
        failures.append(f"ANCHOR MISS ({count}/{expect}): {old[:70]!r}")
        continue
    text = text.replace(old, new)
    print(f"ok ({expect}): {old[:55]!r}")
if failures:
    for f in failures:
        print(f)
    sys.exit(1)
open(P, "w", encoding="utf-8").write(text)
print("episode chip rebuilt")
