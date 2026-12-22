/**
 * The build stamp vite bakes in at build time (scripts/buildId.ts, via the `define` in
 * vite.config.ts and vite.android.config.ts): "<short commit>-<day>", e.g. "8cd2070-2026-12-22".
 * Empty where the constant is not defined (unit tests), via the typeof guard rather than a
 * truthiness check - same trick as the AniList id in core/tracking/anilist.ts.
 */
declare const __HIBIKI_BUILD_ID__: string | undefined;

export function buildId(): string {
  return typeof __HIBIKI_BUILD_ID__ === "string" ? __HIBIKI_BUILD_ID__ : "";
}
