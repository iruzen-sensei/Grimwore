package app.hibiki.apk

import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import eu.kanade.tachiyomi.animesource.online.AnimeHttpSource
import eu.kanade.tachiyomi.network.NetworkHelper
import fi.iki.elonen.NanoHTTPD
import okhttp3.Request
import okhttp3.Response
import java.io.ByteArrayInputStream
import java.io.InputStream

/**
 * Serves /_hibiki/image?s=<source id>&u=<image url>: an APK source's pictures fetched the way the
 * source fetches its pages - its own headers (User-Agent, Referer) and the shared cookie store, so a
 * site behind Cloudflare or DDoS-Guard that let the source in serves its posters too. Loaded by the
 * WebView directly they came back 403. As in the Kotlin app's covers, the client without the
 * challenge interceptor is used: one blocked picture must never open a challenge WebView.
 *
 * Two ways the page reaches a picture, on purpose. The loopback FilesServer when it is up: a real
 * http://127.0.0.1 request NanoHTTPD answers on its own threads, the same road downloaded episodes
 * take (see FilesServer's header for why intercepted responses are the wrong pipe at scale). And
 * the WebView's interceptor as the fallback when that server could not start: it blocks one of
 * WebView's request threads for the whole fetch, which a manga chapter's worth of pages - loaded
 * five and six at a time beside the workers' bridge calls, which park those same threads - could
 * starve. Everything after the fetch is shared: [fetchImage] is the one place headers are chosen,
 * stats are counted and failures are shaped.
 */
object ApkImageProxy {
    const val PATH = "/_hibiki/image"
    private const val FIRST_LOAD_WAIT_MS = 20_000L

    /** MangaDex's uploads CDN serves a 512px thumbnail beside every cover (`….jpg.512.jpg`): a
     *  grid cell shows it at a fraction of the full art's bytes - covers run to multiple
     *  megabytes, the thumbnail to tens of kilobytes. */
    private const val MANGADEX_UPLOADS = "https://uploads.mangadex.org/covers/"

    /** The fetch itself, as a seam so tests can answer without the network. */
    fun interface Fetcher {
        fun run(request: Request): Response
    }

    var fetcher: Fetcher = Fetcher { request -> NetworkHelper.instance().imageClient.newCall(request).execute() }

    /** The proxied form of [url] for the page, or [url] itself when it is not a web address. */
    @JvmStatic
    fun wrap(sourceId: String, url: String?): String? {
        if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) return url
        // Through the loopback server when it is up (absolute URL, off WebView's request threads);
        // relative, for the interceptor, when it is not.
        val base = app.hibiki.FilesServer.urlBase() ?: ""
        return "$base$PATH?s=${percentEncode(sourceId)}&u=${percentEncode(url)}"
    }

    /** The proxied form of a COVER url: the CDN's own thumbnail variant where one is known to
     *  exist, the cover as it is otherwise. A chapter's pages must go through [wrap] - only
     *  covers have a smaller variant worth taking. */
    @JvmStatic
    fun cover(sourceId: String, url: String?): String? {
        if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) return wrap(sourceId, url)
        val variant = if (url.startsWith(MANGADEX_UPLOADS) && !url.endsWith(".512.jpg")) "$url.512.jpg" else url
        return wrap(sourceId, variant)
    }

    /** Percent-encoding of the unreserved set, spelled here rather than borrowed from android.net.Uri
     *  so the JVM unit tests can call [wrap] - Uri's methods are not mocked off-device. */
    private fun percentEncode(value: String): String {
        val out = StringBuilder()
        for (b in value.toByteArray(Charsets.UTF_8)) {
            val c = b.toInt() and 0xff
            if (c in 65..90 || c in 97..122 || c in 48..57 || c == 45 || c == 46 || c == 95 || c == 126) out.append(c.toChar())
            else out.append(String.format("%%%02X", c))
        }
        return out.toString()
    }

    /** The interceptor's fallback shape: a WebResourceResponse, built on the shared fetch. */
    fun handle(request: WebResourceRequest): WebResourceResponse {
        val answer = fetchImage(request.url.getQueryParameter("s"), request.url.getQueryParameter("u"))
        return WebResourceResponse(answer.mime, null, answer.code, answer.reason,
            mapOf("Cache-Control" to "max-age=86400", "Access-Control-Allow-Origin" to "*"), answer.body)
    }

    /** The loopback server's shape: a NanoHTTPD response, built on the same fetch. */
    @JvmStatic
    fun serve(sourceId: String?, url: String?): NanoHTTPD.Response {
        val answer = fetchImage(sourceId, url)
        val status = NanoHTTPD.Response.Status.lookup(answer.code) ?: NanoHTTPD.Response.Status.INTERNAL_ERROR
        val response = if (answer.length >= 0)
            NanoHTTPD.newFixedLengthResponse(status, answer.mime, answer.body, answer.length)
        else
            NanoHTTPD.newChunkedResponse(status, answer.mime, answer.body)
        response.addHeader("Cache-Control", "max-age=86400")
        response.addHeader("Access-Control-Allow-Origin", "*")
        return response
    }

    /** A fetched picture in the shape both serving paths answer from. */
    private class Answer(val code: Int, val reason: String, val mime: String, val body: InputStream, val length: Long)

    private fun fetchImage(sourceId: String?, url: String?): Answer {
        // A poster from the page's cache can be asked for before the extensions have loaded, and
        // without its source's headers the site refuses it - the picture stayed broken all session.
        val headers = sourceId?.let { id ->
            (ApkSourceRegistry.adapter(id) ?: ApkSourceRegistry.awaitFirstLoad(FIRST_LOAD_WAIT_MS).let {
                ApkSourceRegistry.adapter(id)
            })?.catalogue?.let { it as? AnimeHttpSource }?.headers
                ?: (ApkSourceRegistry.mangaAdapter(id) ?: ApkSourceRegistry.awaitFirstLoad(FIRST_LOAD_WAIT_MS).let {
                    ApkSourceRegistry.mangaAdapter(id)
                })?.catalogue?.let { it as? eu.kanade.tachiyomi.source.online.HttpSource }?.headers
        }
        if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) return failure(400, "Bad Request")
        return try {
            val builder = Request.Builder().url(url)
            headers?.let { builder.headers(it) }
            var request = builder.build()
            var response = fetcher.run(request)
            // An image request answered with an HTML page is an edge challenge on the
            // browser-shaped User-Agent the source's headers carry - MangaDex's uploads CDN
            // answers every browser UA with a verification page while letting plain app UAs
            // (OkHttp's own default) straight through. One retry with the UA dropped, the rest
            // of the source's headers kept, is exactly what such a challenge lets pass.
            if (response.isSuccessful && response.header("Content-Type")?.startsWith("text/html") == true) {
                response.close()
                request = request.newBuilder().removeHeader("User-Agent").build()
                response = fetcher.run(request)
            }
            if (!response.isSuccessful) {
                app.hibiki.ImageStats.failure()
                response.close()
                return failure(response.code, "Upstream ${response.code}")
            }
            val type = response.header("Content-Type")?.substringBefore(';')?.trim() ?: "image/jpeg"
            val body: InputStream = app.hibiki.ImageStats.track(response)
            Answer(200, "OK", type, body, response.body?.contentLength() ?: -1L)
        } catch (error: Exception) {
            app.hibiki.ImageStats.failure()
            failure(502, "Bad Gateway")
        } catch (error: Throwable) {
            // This can run on a WebView request thread, where an uncaught throw (an OutOfMemoryError
            // on a huge page among them) takes the whole app down with it. A failed picture is
            // the recoverable outcome here; the process dying is not.
            app.hibiki.ImageStats.failure()
            failure(502, "Bad Gateway")
        }
    }

    private fun failure(code: Int, reason: String) =
        Answer(code, reason, "text/plain", ByteArrayInputStream(ByteArray(0)), 0L)
}
