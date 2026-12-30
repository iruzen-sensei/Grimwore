package app.hibiki

import fi.iki.elonen.NanoHTTPD
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.ByteArrayOutputStream

/**
 * The loopback serving shape of the stream proxy (FilesServer's /_hibiki/stream route - the
 * primary path; the WebView-interceptor fallback answers from the same shared fetch): what is
 * under test is the mapping - status, the headers the player reads back (X-Hibiki-Final-Url for
 * hls.js's relative-URL resolution, the CORS header a cross-origin XHR needs, Content-Range for
 * the media element), the Range and session headers the fetch actually carried, and the
 * unknown-session refusal. The fetch itself is scripted, so no test touches the network.
 */
class StreamProxyTest {
    private var seen: Request? = null

    @Before
    fun script() {
        seen = null
        // android.util.Log is a not-mocked stub in JVM unit tests - silent, not throwing.
        StreamProxy.setLogger(object : StreamProxy.Logger {
            override fun debug(tag: String, line: String) {}
            override fun warn(tag: String, line: String, error: Throwable) {}
        })
        StreamProxy.setFetcher { request ->
            seen = request
            Response.Builder()
                .request(request)
                .protocol(Protocol.HTTP_1_1)
                .code(206)
                .message("Partial Content")
                .header("Content-Type", "video/mp2t")
                .header("Content-Range", "bytes 0-1023/4096")
                .body(ByteArray(1024).toResponseBody("video/mp2t".toMediaType()))
                .build()
        }
    }

    @After
    fun restore() {
        // A later test in this JVM must not silently inherit the script.
        StreamProxy.setFetcher { throw IllegalStateException("the network fetch must not run in a unit test") }
        StreamProxy.setLogger(object : StreamProxy.Logger {
            override fun debug(tag: String, line: String) {}
            override fun warn(tag: String, line: String, error: Throwable) {}
        })
    }

    private fun readAll(input: java.io.InputStream): ByteArray {
        val out = ByteArrayOutputStream()
        input.use { stream -> stream.copyTo(out) }
        return out.toByteArray()
    }

    private fun headers(vararg pairs: Pair<String, String>): Map<String, String> = pairs.toMap()

    @Test
    fun `loopback serve maps status, headers and body`() {
        val sid = StreamProxy.register(headers("Referer" to "https://site.test/"))
        try {
            val response = StreamProxy.serve(sid, "https://cdn.test/v/1.ts", "bytes=0-1023")
            assertEquals(NanoHTTPD.Response.Status.PARTIAL_CONTENT, response.status)
            assertEquals("video/mp2t", response.mimeType)
            assertEquals(1024, readAll(response.data).size)
            // What the player reads back: the final URL after redirects (hls.js resolves
            // relative segment URLs against it), the CORS header a cross-origin XHR needs, and
            // the range the media element asked about.
            assertEquals("https://cdn.test/v/1.ts", response.getHeader("X-Hibiki-Final-Url"))
            assertEquals("*", response.getHeader("Access-Control-Allow-Origin"))
            assertEquals("bytes 0-1023/4096", response.getHeader("Content-Range"))
            // What the fetch carried: the session's own headers and the player's Range.
            assertEquals("https://site.test/", seen?.header("Referer"))
            assertEquals("bytes=0-1023", seen?.header("Range"))
        } finally {
            StreamProxy.unregister(sid)
        }
    }

    @Test
    fun `a session without a User-Agent gets the host's own`() {
        val sid = StreamProxy.register(headers("Referer" to "https://site.test/"))
        try {
            StreamProxy.serve(sid, "https://cdn.test/v/1.ts", null)
            assertNotNull(seen?.header("User-Agent"))
        } finally {
            StreamProxy.unregister(sid)
        }
    }

    @Test
    fun `an unknown session is refused without a fetch`() {
        val response = StreamProxy.serve("no-such-sid", "https://cdn.test/v/1.ts", null)
        assertEquals(NanoHTTPD.Response.Status.BAD_REQUEST, response.status)
        assertNotNull(response.getHeader("X-Hibiki-Error"))
        assertTrue("a refused session must not reach the network", seen == null)
    }

    @Test
    fun `unregistering ends the session`() {
        val sid = StreamProxy.register(headers("Referer" to "https://site.test/"))
        StreamProxy.unregister(sid)
        val response = StreamProxy.serve(sid, "https://cdn.test/v/1.ts", null)
        assertEquals(NanoHTTPD.Response.Status.BAD_REQUEST, response.status)
    }
}
