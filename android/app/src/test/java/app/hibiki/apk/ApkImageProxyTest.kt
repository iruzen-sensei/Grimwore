package app.hibiki.apk

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * ApkImageProxy's two load-shaping rules, without the network:
 *  - cover() takes the CDN's thumbnail variant where one is known (MangaDex's `.512.jpg`), so a
 *    grid of posters stops pulling multi-megabyte cover art;
 *  - a picture answered with an HTML page (an edge challenge on the browser-shaped User-Agent the
 *    source's headers carry) is retried once with the UA dropped, keeping the rest of the headers.
 */
class ApkImageProxyTest {
    private val originalFetcher = ApkImageProxy.fetcher

    @After
    fun restore() {
        ApkImageProxy.fetcher = originalFetcher
    }

    @Test
    fun `a MangaDex cover takes the CDN's 512px thumbnail variant`() {
        val url = "https://uploads.mangadex.org/covers/f1db0537-aadf-40b7-8ab1-4d16152d259a/f6ef686b-8f1e-4a26-a314-4b55e969416f.jpg"
        val proxied = ApkImageProxy.cover("apkm:1", url)!!
        assertTrue("proxied $proxied should carry the variant" , proxied.contains(encodeURIComponent(url + ".512.jpg")))
    }

    @Test
    fun `a cover that already asks for the variant is left as it is`() {
        val url = "https://uploads.mangadex.org/covers/x/cover.jpg.512.jpg"
        assertEquals(ApkImageProxy.wrap("apkm:1", url), ApkImageProxy.cover("apkm:1", url))
    }

    @Test
    fun `another CDN's cover passes through untouched`() {
        val url = "https://img.example.com/covers/cover.jpg"
        assertEquals(ApkImageProxy.wrap("apkm:1", url), ApkImageProxy.cover("apkm:1", url))
    }

    @Test
    fun `a null or non-web cover wraps the same way wrap does`() {
        assertNull(ApkImageProxy.cover("apkm:1", null))
        assertEquals("data:image/png;base64,AAA", ApkImageProxy.cover("apkm:1", "data:image/png;base64,AAA"))
    }

    /** A fetcher that answers each call in order and records every request it saw. */
    private class ScriptedFetcher(private val answers: List<(Request) -> Response>) {
        val requests = mutableListOf<Request>()
        var call = 0
        val fetcher = ApkImageProxy.Fetcher { request ->
            requests.add(request)
            answers[minOf(call, answers.size - 1)].invoke(request).also { call++ }
        }
    }

    private fun htmlPage(request: Request): Response = Response.Builder()
        .request(request)
        .protocol(Protocol.HTTP_1_1)
        .code(200)
        .message("OK")
        .header("Content-Type", "text/html; charset=utf-8")
        .body("<!doctype html><title>Browser verification</title>".toResponseBody("text/html".toMediaType()))
        .build()

    private fun jpeg(request: Request, withUa: Boolean = true): Response = Response.Builder()
        .request(request)
        .protocol(Protocol.HTTP_1_1)
        .code(200)
        .message("OK")
        .header("Content-Type", "image/jpeg")
        .apply { if (withUa) header("User-Agent", "Mozilla/5.0 (Linux; Android 14) Mobile Safari/537.36") }
        .body(byteArrayOf(0xff.toByte(), 0xd8.toByte(), 0xff.toByte(), 0xe0.toByte()).toResponseBody("image/jpeg".toMediaType()))
        .build()

    @Test
    fun `a picture answered with a challenge page is refetched once without the User-Agent`() {
        val scripted = ScriptedFetcher(listOf({ htmlPage(it) }, { jpeg(it) }))
        ApkImageProxy.fetcher = scripted.fetcher
        val answer = ApkImageProxy.serve(null, "https://uploads.mangadex.org/covers/x/cover.jpg")
        assertEquals(2, scripted.requests.size)
        // The retry is the one that dropped the UA - what the challenge lets through.
        assertNull(scripted.requests[1].header("User-Agent"))
        assertEquals(fi.iki.elonen.NanoHTTPD.Response.Status.OK, answer.status)
        assertEquals("image/jpeg", answer.mimeType)
        assertEquals(4, answer.data.readBytes().size)
    }

    @Test
    fun `a picture answered with the image itself is not refetched`() {
        val scripted = ScriptedFetcher(listOf({ jpeg(it) }))
        ApkImageProxy.fetcher = scripted.fetcher
        val answer = ApkImageProxy.serve(null, "https://img.example/covers/cover.jpg")
        assertEquals(1, scripted.requests.size)
        assertEquals(fi.iki.elonen.NanoHTTPD.Response.Status.OK, answer.status)
        assertEquals("image/jpeg", answer.mimeType)
        assertEquals(4, answer.data.readBytes().size)
    }

    private fun encodeURIComponent(value: String): String {
        val out = StringBuilder()
        for (b in value.toByteArray(Charsets.UTF_8)) {
            val c = b.toInt() and 0xff
            if (c in 65..90 || c in 97..122 || c in 48..57 || c == 45 || c == 46 || c == 95 || c == 126) out.append(c.toChar())
            else out.append(String.format("%%%02X", c))
        }
        return out.toString()
    }
}
