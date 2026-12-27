#!/usr/bin/env python3
"""Round 2: thread the reader's fit-width basis into both PageImage calls, and give the
desktop sources page and the catalog page their one level-one heading (phone sources
already has one via MobilePageHeader, so the desktop h1 hides on the phone)."""
import sys

R = "src/renderer/src/routes/"
P = "src/renderer/src/pages/"

patches = [
    (R + "read.$sourceId.$mangaId.$chapterId.tsx",
     '''            <PageImage
              src={readerPageSrc(page.url)}
              alt={`Page ${pageIndex + 1}`}
              fit={fit}
            />''',
     '''            <PageImage
              src={readerPageSrc(page.url)}
              alt={`Page ${pageIndex + 1}`}
              fit={fit}
              className={fit === "width" ? (secondPage ? "w-1/2" : "w-full") : undefined}
            />''',
     1),
    (R + "read.$sourceId.$mangaId.$chapterId.tsx",
     '''            <PageImage
              src={readerPageSrc(secondPage.url)}
              alt={`Page ${pageIndex + 2}`}
              fit={fit}
            />''',
     '''            <PageImage
              src={readerPageSrc(secondPage.url)}
              alt={`Page ${pageIndex + 2}`}
              fit={fit}
              className={fit === "width" ? "w-1/2" : undefined}
            />''',
     1),
    (P + "sources.tsx",
     '''  return (
    <div className={cn("flex min-h-full flex-col bg-app-bg", embedded && "mobile:min-h-0 mobile:bg-transparent")}>
      <div className={cn("px-8 pt-8 mobile:px-4 mobile:pt-2", embedded && "mobile:pt-0")}>''',
     '''  return (
    <div className={cn("flex min-h-full flex-col bg-app-bg", embedded && "mobile:min-h-0 mobile:bg-transparent")}>
      {/* The desktop page has no heading of its own (the phone's is the MobilePageHeader),
          so this sr-only h1 is it - and hides on the phone to keep the page to one h1. */}
      <h1 className="sr-only mobile:hidden">{t("nav.sources")}</h1>
      <div className={cn("px-8 pt-8 mobile:px-4 mobile:pt-2", embedded && "mobile:pt-0")}>''',
     1),
    (P + "catalog.tsx",
     '''    <div className="min-h-full bg-app-bg px-8 py-8 pb-16 mobile:px-4 mobile:pb-6 mobile:pt-3">
      <PullToRefresh onRefresh={() => (source ? refetchFromFirstPage(queryClient, browseKey) : sources.refetch())} />''',
     '''    <div className="min-h-full bg-app-bg px-8 py-8 pb-16 mobile:px-4 mobile:pb-6 mobile:pt-3">
      <h1 className="sr-only">{t("nav.catalog")}</h1>
      <PullToRefresh onRefresh={() => (source ? refetchFromFirstPage(queryClient, browseKey) : sources.refetch())} />''',
     1),
]

failures = []
for path, old, new, expect in patches:
    text = open(path, encoding="utf-8").read()
    count = text.count(old)
    if count != expect:
        failures.append(f"ANCHOR MISS ({count}/{expect}): {path}: {old[:70]!r}")
        continue
    open(path, "w", encoding="utf-8").write(text.replace(old, new))
    print(f"ok: {path}: {old[:55]!r}")

print("\n--- phone search page (routes/search.tsx) head, for the audit's 'search (phone)' h1 ---")
head = open(R + "search.tsx", encoding="utf-8").read()
print(head[:700])
for f in failures:
    print(f)
sys.exit(1 if failures else 0)
