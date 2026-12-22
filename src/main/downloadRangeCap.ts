/** The cap an open-ended Range answer over the downloads scheme is trimmed to: one fortieth of
 *  the file, clamped between 3 and 16 MB - the same rule the Android WebView's FilesServer
 *  proved out (see its own comment for the history). Small files answer whole; a 4 GB movie
 *  answers in 16 MB pieces, so a seek costs one round trip's worth of bytes instead of a
 *  fresh rest-of-file response - the shape a multi-gigabyte stream could not deliver without
 *  stuttering, when every seek aborted it and restarted another one. */
export function downloadReplyCap(size: number): number {
  return Math.max(3 * 1024 * 1024, Math.min(16 * 1024 * 1024, Math.floor(size / 40)));
}
