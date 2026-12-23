import { downloadFileUrl } from "@/lib/hibiki";

/**
 * The src a reader page's <img> should load. Two shapes arrive from the main process:
 * a URL of some scheme - the APK host already proxied a source's page as
 * `hibiki-apk-image://img?s=<source>&u=<url>` (the source's own headers ride inside the host),
 * and plain http/data/blob urls - or an absolute filesystem path, the pages of a chapter
 * downloaded to disk. Anything carrying a scheme passes through untouched; wrapping a proxied
 * url into the downloads scheme (the bug this module replaced) made every online page a 404:
 * the download handler read "hibiki-apk-image://…" as a filename.
 */
export function readerPageSrc(url: string): string {
  // Two or more scheme characters: a one-letter "scheme" is a Windows drive letter, and a
  // downloaded chapter's absolute path is exactly where the download scheme is meant to take over.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(url)) return url;
  return downloadFileUrl(url);
}
