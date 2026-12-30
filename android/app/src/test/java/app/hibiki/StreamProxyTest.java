package app.hibiki;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import fi.iki.elonen.NanoHTTPD;
import java.io.ByteArrayOutputStream;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import okhttp3.MediaType.Companion.toMediaType;
import okhttp3.Protocol;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody.Companion.toResponseBody;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/**
 * The loopback serving shape of the stream proxy (FilesServer's /_hibiki/stream route - the
 * primary path; the WebView-interceptor fallback answers from the same shared fetch): what is
 * under test is the mapping - status, the headers the player reads back (X-Hibiki-Final-Url for
 * hls.js's relative-URL resolution, the CORS header a cross-origin XHR needs, Content-Range for
 * the media element), the Range and session headers the fetch actually carried, and the
 * unknown-session refusal. The fetch itself is scripted, so no test touches the network.
 */
public class StreamProxyTest {
    private final AtomicReference<Request> seen = new AtomicReference<>();

    @Before
    public void script() {
        seen.set(null);
        StreamProxy.setFetcher(new StreamProxy.Fetcher() {
            @Override public Response run(Request request) {
                seen.set(request);
                return new Response.Builder()
                    .request(request)
                    .protocol(Protocol.HTTP_1_1)
                    .code(206)
                    .message("Partial Content")
                    .header("Content-Type", "video/mp2t")
                    .header("Content-Range", "bytes 0-1023/4096")
                    .body(new byte[1024].toResponseBody("video/mp2t".toMediaType()))
                    .build();
            }
        });
    }

    @After
    public void restore() {
        // A later test in this JVM must not silently inherit the script.
        StreamProxy.setFetcher(new StreamProxy.Fetcher() {
            @Override public Response run(Request request) {
                throw new IllegalStateException("the network fetch must not run in a unit test");
            }
        });
    }

    private static byte[] readAll(java.io.InputStream in) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
        return out.toByteArray();
    }

    @Test
    public void loopbackServeMapsStatusHeadersAndBody() throws Exception {
        String sid = StreamProxy.register(headers("Referer", "https://site.test/"));
        try {
            NanoHTTPD.Response response = StreamProxy.serve(sid, "https://cdn.test/v/1.ts", "bytes=0-1023");
            assertEquals(NanoHTTPD.Response.Status.PARTIAL_CONTENT, response.getStatus());
            assertEquals("video/mp2t", response.getMimeType());
            assertEquals(1024, readAll(response.getData()).length);
            // What the player reads back: the final URL after redirects (hls.js resolves relative
            // segment URLs against it), the CORS header a cross-origin XHR needs, and the range
            // the media element asked about.
            assertEquals("https://cdn.test/v/1.ts", response.getHeader("X-Hibiki-Final-Url"));
            assertEquals("*", response.getHeader("Access-Control-Allow-Origin"));
            assertEquals("bytes 0-1023/4096", response.getHeader("Content-Range"));
            // What the fetch carried: the session's own headers and the player's Range.
            assertEquals("https://site.test/", seen.get().header("Referer"));
            assertEquals("bytes=0-1023", seen.get().header("Range"));
        } finally {
            StreamProxy.unregister(sid);
        }
    }

    @Test
    public void aSessionWithoutAUserAgentGetsTheHostsOwn() {
        String sid = StreamProxy.register(headers("Referer", "https://site.test/"));
        try {
            StreamProxy.serve(sid, "https://cdn.test/v/1.ts", null);
            assertNotNull(seen.get().header("User-Agent"));
        } finally {
            StreamProxy.unregister(sid);
        }
    }

    @Test
    public void anUnknownSessionIsRefusedWithoutAFetch() {
        NanoHTTPD.Response response = StreamProxy.serve("no-such-sid", "https://cdn.test/v/1.ts", null);
        assertEquals(NanoHTTPD.Response.Status.BAD_REQUEST, response.getStatus());
        assertNotNull(response.getHeader("X-Hibiki-Error"));
        assertTrue("a refused session must not reach the network", seen.get() == null);
    }

    @Test
    public void unregisteringEndsTheSession() {
        String sid = StreamProxy.register(headers("Referer", "https://site.test/"));
        StreamProxy.unregister(sid);
        NanoHTTPD.Response response = StreamProxy.serve(sid, "https://cdn.test/v/1.ts", null);
        assertEquals(NanoHTTPD.Response.Status.BAD_REQUEST, response.getStatus());
    }

    private static Map<String, String> headers(String... pairs) {
        Map<String, String> map = new HashMap<>();
        for (int i = 0; i + 1 < pairs.length; i += 2) map.put(pairs[i], pairs[i + 1]);
        return map;
    }
}
