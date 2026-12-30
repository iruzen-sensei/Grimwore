import { eq } from "drizzle-orm";
import type { HibikiApi } from "@shared/hibikiApi";
import type { RepositoryFetchResult } from "@shared/types";
import { sourceRepositories } from "../db/schema";
import { repositoryAlreadyAddedError } from "@shared/repositoryErrors";
import { DEFAULT_APK_CURSED_REPOSITORY_URL, DEFAULT_APK_KEIYOUSHI_REPOSITORY_URL, DEFAULT_APK_MANGA_REPOSITORY_URL, DEFAULT_APK_REPOSITORY_URL, DEFAULT_REPOSITORY_URL, fetchRepositoryResult, repositoryIndexCandidates, repositoryKey, resolveRepositoryUrl } from "../marketplace";
import { logger } from "../logger";
import { getPlatform } from "../platform";

const getDb = () => getPlatform().db.get();

// Where each one-time seeding is remembered, so removing a preinstalled repository sticks.
const DEFAULT_REPOSITORY_SEEDED = "default-repository-seeded";
const APK_REPOSITORY_SEEDED = "apk-repository-seeded";
const APK_MANGA_REPOSITORIES_SEEDED = "apk-manga-repositories-seeded";
// Keiyoushi's arrived in a later build than the other manga repositories, so installs that
// already seeded the first batch get this one through a marker of its own.
const APK_KEIYOUSHI_REPOSITORY_SEEDED = "apk-keiyoushi-repository-seeded";
// Yūzōnō's manga-repo went dead (only deprecation notices, APKs that 404): installations that
// seeded it before that drop it once, through this marker.
const APK_YUZONO_MANGA_REPOSITORY_RETIRED = "apk-yuzono-manga-repository-retired";

/** Adds each preinstalled repository once, sharing one marker between them: a marker is only
 * written after every seed of its group has run, so the group seeds together or not at all -
 * one marker per repository would resurrect a manga repository the user removed whenever a
 * later seed ran and rewrote it. */
async function seedOnce(url: string, markerName: string): Promise<void>;
async function seedOnce(urls: string[], markerName: string): Promise<void>;
async function seedOnce(urlOrUrls: string | string[], markerName: string): Promise<void> {
  const urls = Array.isArray(urlOrUrls) ? urlOrUrls : [urlOrUrls];
  const { files, paths } = getPlatform();
  const marker = files.join(paths.userData, markerName);
  if (await files.exists(marker)) return;
  for (const url of urls) await getDb().insert(sourceRepositories).values({ url, addedAt: Date.now() }).onConflictDoNothing().run();
  await files.writeText(marker, "1");
}

/** Removes a preinstalled repository once, remembered by a marker of its own: for a repository
 * that died (its index went to deprecation notices and its APKs to 404s), so installations that
 * seeded it before stop offering cards that cannot install. */
async function retireOnce(url: string, markerName: string): Promise<void> {
  const { files, paths } = getPlatform();
  const marker = files.join(paths.userData, markerName);
  if (await files.exists(marker)) return;
  await getDb().delete(sourceRepositories).where(eq(sourceRepositories.url, url)).run();
  await files.writeText(marker, "1");
  logger.info("sources", `retired preinstalled repository removed: ${url}`);
}

async function listRepositoryUrls(): Promise<string[]> {
  // hibiki-sources first, so on a fresh install it heads the list (the first repository to list an
  // id owns it); the APK repositories only where APK sources run.
  await seedOnce(DEFAULT_REPOSITORY_URL, DEFAULT_REPOSITORY_SEEDED);
  if (getPlatform().apkSources) {
    await seedOnce(DEFAULT_APK_REPOSITORY_URL, APK_REPOSITORY_SEEDED);
    // Manga alongside the anime one: the reader exists on both platforms, so a fresh install
    // starts with manga sources to browse instead of an empty reader. Yūzōnō's manga-repo left
    // this group when it died (see DEFAULT_APK_MANGA_REPOSITORY_URL); installs that seeded it
    // while it lived drop it once, right here.
    await seedOnce(DEFAULT_APK_CURSED_REPOSITORY_URL, APK_MANGA_REPOSITORIES_SEEDED);
    await seedOnce(DEFAULT_APK_KEIYOUSHI_REPOSITORY_URL, APK_KEIYOUSHI_REPOSITORY_SEEDED);
    await retireOnce(DEFAULT_APK_MANGA_REPOSITORY_URL, APK_YUZONO_MANGA_REPOSITORY_RETIRED);
  }
  const rows = await getDb().select().from(sourceRepositories).all();
  // One URL per repository: copies saved before add() compared addresses (another spelling of the
  // same index) go, the earliest-added one stays.
  const seen = new Set<string>();
  const kept = new Set<string>();
  for (const { url } of [...rows].sort((a, b) => a.addedAt - b.addedAt)) {
    const key = repositoryKey(url);
    if (seen.has(key)) {
      await getDb().delete(sourceRepositories).where(eq(sourceRepositories.url, url)).run();
      logger.info("sources", `duplicate repository removed: ${url}`);
      continue;
    }
    seen.add(key);
    kept.add(url);
  }
  return rows.map((r) => r.url).filter((url) => kept.has(url));
}

/** Throws when the list already holds this repository under any spelling of its address. */
async function assertNotListed(url: string): Promise<void> {
  const key = repositoryKey(url);
  const existing = (await listRepositoryUrls()).find((listed) => repositoryKey(listed) === key);
  if (existing) throw repositoryAlreadyAddedError(existing);
}

/** The repository list and marketplace browsing parts of `window.hibiki.sources`. */
export function createRepositoriesApi(): Pick<HibikiApi["sources"], "repositories" | "marketplace"> {
  return {
    repositories: {
      list: (): Promise<string[]> => listRepositoryUrls(),

      // Anything that points at a repository - its raw index, the index's page on GitHub, or the
      // repository itself - is saved as the raw index URL it resolves to, checked to be an index.
      async add(input: string): Promise<string[]> {
        let url: string;
        try {
          // A direct index address is checked before anything is fetched: re-adding one needs no network.
          const candidates = repositoryIndexCandidates(input);
          if (candidates.length === 1) await assertNotListed(candidates[0]);
          url = await resolveRepositoryUrl(input);
          await assertNotListed(url);
        } catch (error) {
          logger.warn("sources", `repository not added, ${input}: ${error instanceof Error ? error.message : String(error)}`);
          throw error;
        }
        await getDb().insert(sourceRepositories).values({ url, addedAt: Date.now() }).onConflictDoNothing().run();
        logger.info("sources", `repository added: ${url}`);
        return listRepositoryUrls();
      },

      async remove(url: string): Promise<string[]> {
        await getDb().delete(sourceRepositories).where(eq(sourceRepositories.url, url)).run();
        logger.info("sources", `repository removed: ${url}`);
        return listRepositoryUrls();
      },
    },

    marketplace: async (urls: string[]): Promise<RepositoryFetchResult[]> => {
      const results = await Promise.all(urls.map(fetchRepositoryResult));
      for (const result of results) {
        if (!result.ok) logger.warn("sources", `repository unavailable, ${result.url}: ${result.error ?? "?"}`);
      }
      return results;
    },
  };
}
