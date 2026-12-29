package app.hibiki.apk

import android.net.Uri

/**
 * A source's pictures go through the host, which fetches them the way the source does: its own
 * headers (User-Agent, Referer) and the shared cookie store, so a site that let the source in
 * serves its posters too. The page asks for [base]; the application maps that address to this
 * process (see Server.kt, which does the fetching).
 */
object ApkImageProxy {
    /** Where the page loads pictures from; the application tells the host at start what its scheme is. */
    @Volatile
    var base: String = "/_hibiki/image"

    /** MangaDex's uploads CDN serves a 512px thumbnail beside every cover (`….jpg.512.jpg`): a
     *  grid cell shows it at a fraction of the full art's bytes - covers run to multiple
     *  megabytes, the thumbnail to tens of kilobytes. Kept in step with the Android twin of
     *  this file (the two are deliberately parallel). */
    private const val MANGADEX_UPLOADS = "https://uploads.mangadex.org/covers/"

    /** The proxied form of [url] for the page, or [url] itself when it is not a web address. */
    fun wrap(sourceId: String, url: String?): String? {
        if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) return url
        return "$base?s=${Uri.encode(sourceId)}&u=${Uri.encode(url)}"
    }

    /** The proxied form of a COVER url: the CDN's own thumbnail variant where one is known to
     *  exist, the cover as it is otherwise. A chapter's pages must go through [wrap] - only
     *  covers have a smaller variant worth taking. */
    fun cover(sourceId: String, url: String?): String? {
        if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) return wrap(sourceId, url)
        val variant = if (url.startsWith(MANGADEX_UPLOADS) && !url.endsWith(".512.jpg")) "$url.512.jpg" else url
        return wrap(sourceId, variant)
    }
}
