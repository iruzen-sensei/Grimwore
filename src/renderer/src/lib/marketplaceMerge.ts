import type { InstalledVersions, MarketplaceExtension, RepositoryFetchResult } from "@shared/types";

/**
 * Every repository's entries merged into one list, one card per extension: the first repository
 * (in stored order) to list an id owns it - the rule that mirrors the Android client and that
 * ScriptExtensionRepository's origin guard depends on - and, for Android packages, the first
 * repository to list the PACKAGE owns it regardless of which language id the entry carries: the
 * same extension appears in several repositories under several per-language ids (MangaDex is the
 * loud case - one package, one name, ~50 ids), and a row of identically-named cards is the same
 * information shown many times over.
 *
 * Shared by the Sources screen and the sidebar's update badge (lib/sourceUpdates.ts), so the two
 * can never disagree about what counts as "the same extension" again - they once did, and the
 * badge and the screen told different stories.
 */
export function mergeMarketplaceExtensions(repositoryUrls: string[], resultByUrl: Map<string, RepositoryFetchResult>): MarketplaceExtension[] {
  const seenIds = new Set<string>();
  const seenPackages = new Set<string>();
  const merged: MarketplaceExtension[] = [];
  for (const url of repositoryUrls) {
    const result = resultByUrl.get(url);
    if (!result?.ok) continue;
    for (const extension of result.extensions) {
      if (!seenIds.has(extension.id)) {
        seenIds.add(extension.id);
        const pkg = extension.apkPackage ?? null;
        if (pkg) {
          if (seenPackages.has(pkg)) continue;
          seenPackages.add(pkg);
        }
        merged.push(extension);
      }
    }
  }
  return merged;
}

/**
 * A marketplace card is installed when its own id is, or when the Android package it points at
 * has any source installed: the card's id is one language variant of the package ("apk:<source
 * id>"), while an installed APK source's own id carries the "apkm:" prefix - the ids can never
 * meet, and for a day every installed APK extension read as not-installed (invisible in the
 * Extensions tab, its card still offering Install). The PACKAGE is what the person actually
 * installed; it is the one identity both spellings share. Shared with lib/sourceUpdates.ts for
 * the same reason as the merge - one definition of "installed", not two that can drift.
 */
export function isMarketplaceExtensionInstalled(
  extension: MarketplaceExtension,
  installedVersions: Map<string, string>,
  installedPackages: Set<string>,
): boolean {
  return (
    installedVersions.has(extension.id) ||
    (!!extension.apkPackage && installedPackages.has(extension.apkPackage))
  );
}

/**
 * The installed versions a marketplace card can be looked up by: the installed sources' own ids,
 * plus every installed APK source under the "apk:<id>" spelling its cards carry. A card's id is
 * one language variant of a package ("apk:1000") while the installed source's own id reads
 * "apkm:1000" - ids that never meet, so without the aliases an installed APK extension's card
 * found no version: it showed Install where Manage belonged and never noticed an update (the
 * version comparison saw "not installed"). Shared by the Sources screen and the sidebar's
 * update badge, which the version question must answer the same way.
 */
export function marketplaceVersionIndex(installed: InstalledVersions): Map<string, string> {
  const index = new Map<string, string>();
  for (const [id, version] of Object.entries(installed.sources ?? {})) {
    index.set(id, version);
    if (id.startsWith("apkm:")) index.set(`apk:${id.slice("apkm:".length)}`, version);
  }
  return index;
}
