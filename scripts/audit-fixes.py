#!/usr/bin/env python3
"""Apply the UI-audit a11y/functional fixes. Every patch is an exact-match replace that
must hit exactly `expect` times; the report names anything that did not, so nothing
silently misses. Files with `$` in their names are patched here because the editor's
Read tool refuses them."""
import sys

PATCHES = []  # (file, old, new, expect)

R = "src/renderer/src/routes/"
P = "src/renderer/src/pages/"
C = "src/renderer/src/components/"

# ---------- anime title page: name the screenshot strip; landmark for the phone continue bar ----------
PATCHES += [
    (R + "anime.$sourceId.$animeId.tsx",
     '<button onClick={() => setScreenshotPreview(url)} className="group block w-full overflow-hidden rounded-xl bg-surface ring-1 ring-border">',
     '<button onClick={() => setScreenshotPreview(url)} aria-label={t("detail.viewScreenshot")} className="group block w-full overflow-hidden rounded-xl bg-surface ring-1 ring-border">',
     1),
    (R + "anime.$sourceId.$animeId.tsx",
     '''        <motion.div
          initial={{ opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.24, ease: [0.2, 0.8, 0.2, 1] }}
          className="fixed inset-x-3 z-40 flex items-center gap-2.5"
          style={{ bottom: "calc(0.75rem + var(--safe-bottom))" }}
        >''',
     '''        {/* A landmark of its own (the phone bar floats outside every other one), so screen
            readers can jump to the continue bar as a region rather than losing it in the page. */}
        <motion.section
          aria-label={t("detail.continueWatching")}
          initial={{ opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.24, ease: [0.2, 0.8, 0.2, 1] }}
          className="fixed inset-x-3 z-40 flex items-center gap-2.5"
          style={{ bottom: "calc(0.75rem + var(--safe-bottom))" }}
        >''',
     1),
    (R + "anime.$sourceId.$animeId.tsx", "        </motion.div>,\n        document.body,", "        </motion.section>,\n        document.body,", 1),
    (R + "anime.$sourceId.$animeId.tsx", "text-[10px]", "text-[11px]", 3),
]

# ---------- manga chapter card: no interactive inside interactive ----------
PATCHES += [
    (R + "manga.$sourceId.$mangaId.tsx",
     '''  const card = (
    <Link
      to="/read/$sourceId/$mangaId/$chapterId"
      params={{ sourceId, mangaId, chapterId: chapter.id }}
      className={cn(
        "group relative flex overflow-hidden rounded-xl border transition-colors",
        view === "tiles" ? "h-[76px] flex-col items-center justify-center px-2 text-center" : "h-[62px] items-center gap-3.5 px-3.5",
        isNext ? "border-accent/70 bg-accent/[.09]" : read ? "border-border bg-text/[.02] opacity-60 hover:opacity-100" : "border-border bg-text/[.04] hover:border-accent/40 hover:bg-text/[.07]",
      )}
    >''',
     '''  const card = (
    <div
      className={cn(
        "group relative flex overflow-hidden rounded-xl border transition-colors",
        view === "tiles" ? "h-[76px] flex-col items-center justify-center px-2 text-center" : "h-[62px] items-center gap-3.5 px-3.5",
        isNext ? "border-accent/70 bg-accent/[.09]" : read ? "border-border bg-text/[.02] opacity-60 hover:opacity-100" : "border-border bg-text/[.04] hover:border-accent/40 hover:bg-text/[.07]",
      )}
    >
      {/* The row is a plain container with the link spread over it as an overlay, so the
          pause button sits beside the link instead of inside it (and the link inside the
          phone's row button). On the phone the overlay opens the chapter's sheet, exactly
          as the wrapper button it replaces did. */}
      <Link
        to="/read/$sourceId/$mangaId/$chapterId"
        params={{ sourceId, mangaId, chapterId: chapter.id }}
        onClick={isMobileView ? (event) => { event.preventDefault(); setSheetOpen(true); } : undefined}
        aria-label={label}
        className="absolute inset-0 z-0 rounded-xl"
      />''',
     1),
    (R + "manga.$sourceId.$mangaId.tsx",
     '''      <span className={cn("flex h-10 w-14 shrink-0 flex-col items-center justify-center rounded-xl text-base font-bold tabular-nums transition-colors''',
     '''      <span className={cn("pointer-events-none flex h-10 w-14 shrink-0 flex-col items-center justify-center rounded-xl text-base font-bold tabular-nums transition-colors''',
     1),
    (R + "manga.$sourceId.$mangaId.tsx",
     '<span className="flex min-w-0 flex-1 flex-col text-left">',
     '<span className="pointer-events-none flex min-w-0 flex-1 flex-col text-left">',
     1),
    (R + "manga.$sourceId.$mangaId.tsx",
     '''      <span className="flex shrink-0 items-center gap-1.5">
        {isDownloaded && !downloading && !paused && !queued && (''',
     '''      <span className="relative z-10 flex shrink-0 items-center gap-1.5">
        {isDownloaded && !downloading && !paused && !queued && (''',
     1),
    (R + "manga.$sourceId.$mangaId.tsx",
     '<button onClick={onTogglePause} className="relative flex h-7 w-7 items-center justify-center" title={downloading ? t("downloads.pause") : t("downloads.resume")}>',
     '<button onClick={onTogglePause} className="pointer-events-auto relative flex h-7 w-7 items-center justify-center" title={downloading ? t("downloads.pause") : t("downloads.resume")} aria-label={downloading ? t("downloads.pause") : t("downloads.resume")}>',
     1),
    (R + "manga.$sourceId.$mangaId.tsx",
     '''      </span>
    </Link>
  );''',
     '''      </span>
    </div>
  );''',
     1),
    (R + "manga.$sourceId.$mangaId.tsx",
     '''        <button type="button" className="w-full text-left" onClick={() => setSheetOpen(true)}>
          {card}
        </button>
        <BottomSheet open={sheetOpen}''',
     '''        {card}
        <BottomSheet open={sheetOpen}''',
     1),
]

# ---------- reader: fit width/original actually fit; Escape closes a sheet first ----------
PATCHES += [
    (R + "read.$sourceId.$mangaId.$chapterId.tsx",
     '''const FIT_CLASS: Record<ReaderSettings["fit"], string> = {
  screen: "max-h-full max-w-full object-contain",
  width: "w-auto min-w-full object-contain",
  height: "h-full object-contain",
  original: "object-none",
};''',
     '''const FIT_CLASS: Record<ReaderSettings["fit"], string> = {
  screen: "max-h-full max-w-full object-contain",
  // Fit-width is `w-full` of a wrapper that is itself definitely wide (see PagedView's group):
  // the old `min-w-full` resolved against wrappers sized by their own content, which is no
  // constraint at all - the mode changed nothing. `original` kills the cap so the file's own
  // pixels show, larger than the screen and pannable when they are.
  width: "h-auto w-full object-contain",
  height: "h-full w-auto object-contain",
  original: "max-w-none object-none",
};''',
     1),
    (R + "read.$sourceId.$mangaId.$chapterId.tsx",
     '''        <div className="m-auto flex h-full" style={{ flexDirection: direction === "rtl" && secondPage ? "row-reverse" : "row" }}>''',
     '''        {/* Fit-width needs a definite width to fill: the group itself spans the viewport
            (the spread's two pages then fill half each), every other fit stays content-sized
            and centred by the auto margins. */}
        <div className={cn("m-auto flex h-full", fit === "width" && "w-full")} style={{ flexDirection: direction === "rtl" && secondPage ? "row-reverse" : "row" }}>''',
     1),
    (R + "read.$sourceId.$mangaId.$chapterId.tsx",
     '''      <div className="relative flex min-h-full select-none items-center justify-center">''',
     '''      <div className={cn("relative flex min-h-full select-none items-center justify-center", className)}>''',
     1),
    (R + "read.$sourceId.$mangaId.$chapterId.tsx",
     '''      } else if (event.key === "Escape") navigate({ to: "/manga/$sourceId/$mangaId", params: { sourceId, mangaId } });''',
     '''      } else if (event.key === "Escape") {
        // Escape dismisses an open sheet before it leaves the chapter: a phone reader has no
        // Back key to close the sheet with, and leaving from under it mid-gesture is a surprise.
        if (settingsOpen) setSettingsOpen(false);
        else if (chaptersOpen) setChaptersOpen(false);
        else navigate({ to: "/manga/$sourceId/$mangaId", params: { sourceId, mangaId } });
      }''',
     1),
    (R + "read.$sourceId.$mangaId.$chapterId.tsx",
     '''  }, [turnPage, navigate, sourceId, mangaId, toggleFullscreen, settings.mode, settings.direction, pages.length]);''',
     '''  }, [turnPage, navigate, sourceId, mangaId, toggleFullscreen, settings.mode, settings.direction, pages.length, settingsOpen, chaptersOpen]);''',
     1),
]

# ---------- watch page: name the back button ----------
PATCHES += [
    (R + "watch.$sourceId.$animeId.$groupId.$episodeId.tsx",
     '<button onClick={goBack} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20">',
     '<button onClick={goBack} aria-label={t("detail.back")} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20">',
     1),
]

# ---------- profile: the visible name leads the accessible name; contrast for small text ----------
PATCHES += [
    (P + "profile.tsx",
     '''<button onClick={() => { setDraft(name); setEditing(true); }} aria-label={t("profile.editName")} className="group flex min-w-0 items-center gap-2">''',
     '''<button onClick={() => { setDraft(name); setEditing(true); }} aria-label={`${name} — ${t("profile.editName")}`} className="group flex min-w-0 items-center gap-2">''',
     1),
    (P + "profile.tsx", '<p className="mt-1 text-[11px] text-muted/70">{sub}</p>', '<p className="mt-1 text-[11px] text-muted/80">{sub}</p>', 1),
    (P + "profile.tsx", 'text-xs text-muted/70">{relativeDate', 'text-xs text-muted/80">{relativeDate', 2),
    (P + "profile.tsx", 'truncate text-xs text-muted/70">{dayRange', 'truncate text-xs text-muted/80">{dayRange', 1),
    (P + "profile.tsx", ': "text-muted/60")}>{date.getDate()}', ': "text-muted/80")}>{date.getDate()}', 1),
    (P + "profile.tsx", 'a.unlocked ? "text-text/85" : "text-muted/60"', 'a.unlocked ? "text-text/85" : "text-muted/80"', 1),
    (P + "profile.tsx", "text-[10px]", "text-[11px]", 1),
]

# ---------- small text floors and pill sizes, contrast in the shared bits ----------
PATCHES += [
    (C + "Sidebar.tsx",
     '<span className="absolute -right-2.5 -top-2 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-rose-500 px-[3px] text-[9px] font-bold leading-none text-white">',
     '<span className="absolute -right-2.5 -top-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold leading-none text-white">',
     1),
    (C + "Sidebar.tsx", '<nav className="flex flex-col items-center gap-1">', '<nav aria-label={t("nav.primary")} className="flex flex-col items-center gap-1">', 1),
    (C + "DownloadsIndicator.tsx",
     'variant === "titlebar" ? "-right-1 -top-1 h-3.5 min-w-3.5 px-1 text-[9px]" : "-right-0.5 -top-0.5 h-[18px] min-w-[18px] px-1 text-[10px]"',
     'variant === "titlebar" ? "-right-1 -top-1 h-4 min-w-4 px-1 text-[10px]" : "-right-0.5 -top-0.5 h-5 min-w-5 px-1 text-[11px]"',
     1),
    (C + "MobileTabBar.tsx", "text-[10px]", "text-[11px]", 1),
    (C + "StreakBadge.tsx", "text-[10px]", "text-[11px]", 1),
    (C + "WatchFrameCard.tsx", "text-[10px]", "text-[11px]", 1),
    (C + "AnimeCard.tsx", "text-[10px]", "text-[11px]", 1),
    (C + "AchievementCards.tsx", "text-[10px]", "text-[11px]", 1),
    (P + "searchResults.tsx", "text-[10px]", "text-[11px]", 1),
    (P + "sources.tsx", "text-[10px]", "text-[11px]", 2),
    (C + "RatingButton.tsx", 'shown == null ? "text-muted/50" : toneText(shown)', 'shown == null ? "text-muted/60" : toneText(shown)', 1),
    (C + "RatingButton.tsx", 'filled ? cn(toneText(shown!), "fill-current") : "text-muted/40"', 'filled ? cn(toneText(shown!), "fill-current") : "text-muted/60"', 1),
    (C + "TitleBar.tsx", '"cursor-default text-muted/50"', '"cursor-default text-muted/60"', 2),
    (C + "uibrik/Pagination.tsx", "placeholder:text-muted/60", "placeholder:text-muted/80", 1),
]

# ---------- settings: named swatches, named sections nav, an h1, placeholder contrast ----------
PATCHES += [
    (P + "settings.tsx",
     '''      onClick={onClick}
      title={label}''',
     '''      onClick={onClick}
      title={label}
      aria-label={label}''',
     1),
    (P + "settings.tsx",
     '<nav className="flex w-56 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border px-3 py-8 mobile:hidden">',
     '''<h1 className="sr-only">{t("nav.settings")}</h1>
      <nav aria-label={t("nav.settings")} className="flex w-56 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border px-3 py-8 mobile:hidden">''',
     1),
    (P + "settings.tsx", "placeholder:text-muted/60", "placeholder:text-muted/80", 1),
]

# ---------- phone pages whose segment bar replaced the heading ----------
PATCHES += [
    (P + "downloads.tsx",
     '''{isMobile ? <LibrarySegments active="/downloads" /> : <h1''',
     '''{isMobile ? <><h1 className="sr-only">{t("downloads.title")}</h1><LibrarySegments active="/downloads" /></> : <h1''',
     1),
    (P + "history.tsx",
     '''{isMobile ? <LibrarySegments active="/history" /> : <h1''',
     '''{isMobile ? <><h1 className="sr-only">{t("history.title")}</h1><LibrarySegments active="/history" /></> : <h1''',
     1),
    (P + "library.tsx",
     '''      {isMobile && <LibrarySegments active="/library" />}''',
     '''      <h1 className="sr-only">{t("library.title")}</h1>
      {isMobile && <LibrarySegments active="/library" />}''',
     1),
]

def main():
    failures = []
    for path, old, new, expect in PATCHES:
        with open(path, encoding="utf-8") as fh:
            text = fh.read()
        count = text.count(old)
        if count != expect:
            failures.append(f"ANCHOR MISS ({count}/{expect}): {path}: {old[:80]!r}")
            continue
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text.replace(old, new))
        print(f"ok ({expect}): {path}: {old[:60]!r}")
    print("\n=== page contexts still to see (for the remaining h1 inserts) ===")
    for path, around in [(P + "sources.tsx", 405), (P + "catalog.tsx", 137)]:
        lines = open(path, encoding="utf-8").read().splitlines()
        print(f"--- {path} around {around} ---")
        for i in range(around - 2, min(around + 6, len(lines))):
            print(f"{i + 1}: {lines[i]}")
    print(f"\n{len(failures)} anchor failures")
    for f in failures:
        print(f)
    sys.exit(1 if failures else 0)

main()
