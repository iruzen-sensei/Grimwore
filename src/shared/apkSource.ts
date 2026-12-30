/** True for a source id that came from an Android package extension - "apk:" an Aniyomi anime
 *  extension, "apkm:" a Mihon manga one - as opposed to a JavaScript source's plain id.
 *
 *  The same rule core/extensions/runtime.ts applies (its own isApkSource), stated once here so
 *  the renderer can apply the identical test without importing the main process's module. */
export function isApkSourceId(sourceId: string): boolean {
  return sourceId.startsWith("apk:") || sourceId.startsWith("apkm:");
}
