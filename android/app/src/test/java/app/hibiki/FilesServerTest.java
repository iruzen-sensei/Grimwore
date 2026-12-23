package app.hibiki;

import static org.junit.Assert.*;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/**
 * FilesServer's HTTP answers, end to end over a real socket - the server the WebView's media
 * element and hls.js download episodes from. Until this file, its behaviour was only argued,
 * never executed (see CONTEXT.md for the failure history that paid for it).
 *
 * The real NanoHTTPD-based server runs on an ephemeral loopback port serving a temp directory;
 * the tests speak HTTP to it exactly as the WebView would.
 */
public class FilesServerTest {

    // ---- Range parsing (LocalFiles.parseRangePublic, shared with FilesServer) -------------------

    @Test
    public void parsesAllThreeRangeFormsLongSafe() {
        long size = 3_500_000_000L; // larger than an int
        long[] closed = LocalFiles.parseRangePublic("bytes=2147483648-2147484703", size);
        assertNotNull(closed);
        assertEquals(2147483648L, closed[0]);
        assertEquals(2147484703L, closed[1]);

        long[] open = LocalFiles.parseRangePublic("bytes=1073741824-", size);
        assertNotNull(open);
        assertEquals(1073741824L, open[0]);
        assertEquals(size - 1, open[1]);

        long[] suffix = LocalFiles.parseRangePublic("bytes=-500", size);
        assertNotNull(suffix);
        assertEquals(size - 500, suffix[0]);
        assertEquals(size - 1, suffix[1]);
    }

    @Test
    public void rangeBeyondFileIsNotSatisfiable() {
        assertSame(LocalFiles.rangeNotSatisfiableSentinel(), LocalFiles.parseRangePublic("bytes=4000000000-", 3_500_000_000L));
        long[] endPastFile = LocalFiles.parseRangePublic("bytes=3499999900-3600000000", 3_500_000_000L);
        assertNotNull(endPastFile); // the end is clamped to the file, not rejected
        assertEquals(3_499_999_900L, endPastFile[0]);
        assertEquals(3_499_999_999L, endPastFile[1]);
    }

    @Test
    public void unparsableOrMultiRangeServesTheWholeFile() {
        assertNull(LocalFiles.parseRangePublic(null, 100));
        assertNull(LocalFiles.parseRangePublic("chunks=0-1", 100));
        assertNull(LocalFiles.parseRangePublic("bytes=0-1,5-6", 100));
        assertNull(LocalFiles.parseRangePublic("bytes=a-b", 100));
    }

    // ---- URL encoding ---------------------------------------------------------------------------

    @Test
    public void urlForEncodesEverythingUnsafe() {
        assertEquals("http://127.0.0.1:" + FilesServer.PORT + "/f/data/user/0/app/files/downloads/Title/Episode%201.ts",
            FilesServer.urlFor("/data/user/0/app/files/downloads/Title/Episode 1.ts"));
    }

    @Test
    public void urlForKeepsSafeCharacters() {
        assertEquals("http://127.0.0.1:" + FilesServer.PORT + "/f/data/user/0/app/files/downloads/Bungo_Stray-Dogs/ep.4.ts",
            FilesServer.urlFor("/data/user/0/app/files/downloads/Bungo_Stray-Dogs/ep.4.ts"));
    }

    @Test
    public void urlForEncodesUnicodeAsItsUtf8Bytes() {
        String url = FilesServer.urlFor("/data/user/0/app/files/downloads/暗号/movie.ts");
        // 暗号 in UTF-8 is e6 9a 97 e5 8f b7.
        assertTrue(url.endsWith("/f/data/user/0/app/files/downloads/%e6%9a%97%e5%8f%b7/movie.ts"));
    }

    // ---- the server, over a real socket ---------------------------------------------------------

    private File dir;
    private File bigFile;
    private FilesServer server;
    private String base;

    @Before
    public void startServer() throws Exception {
        dir = Files.createTempDirectory("hibiki-files-test").toFile();
        bigFile = new File(dir, "movie.ts");
        byte[] chunk = new byte[64 * 1024];
        for (int i = 0; i < chunk.length; i++) chunk[i] = (byte) (i * 31);
        try (java.io.FileOutputStream out = new java.io.FileOutputStream(bigFile)) {
            for (int i = 0; i < 80; i++) out.write(chunk); // 5 MB
        }
        server = new FilesServer(dir);
        base = "http://127.0.0.1:" + server.getListeningPort();
    }

    @After
    public void stopServer() {
        server.stop();
    }

    private HttpURLConnection get(String path, String range) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(base + path).openConnection();
        if (range != null) c.setRequestProperty("Range", range);
        c.setConnectTimeout(5000);
        c.setReadTimeout(30_000);
        return c;
    }

    private byte[] body(HttpURLConnection c) throws IOException {
        InputStream in = c.getResponseCode() < 400 ? c.getInputStream() : c.getErrorStream();
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buffer = new byte[64 * 1024];
        int n;
        while (in != null && (n = in.read(buffer)) != -1) out.write(buffer, 0, n);
        return out.toByteArray();
    }

    private byte[] slice(long from, int length) throws IOException {
        byte[] all = java.nio.file.Files.readAllBytes(bigFile.toPath());
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        out.write(all, (int) from, length);
        return out.toByteArray();
    }

    @Test
    public void servesAPlainGetFromByteZero() throws Exception {
        HttpURLConnection c = get("/f/" + encoded(bigFile.getCanonicalPath()), null);
        assertEquals(200, c.getResponseCode());
        assertEquals("video/mp2t", c.getHeaderField("Content-Type"));
        // A plain GET is answered whole - correct HTTP, and a real socket streams with
        // backpressure, unlike the interception pipe this server exists to bypass.
        assertEquals(String.valueOf(bigFile.length()), c.getHeaderField("Content-Length"));
        assertArrayEquals(java.nio.file.Files.readAllBytes(bigFile.toPath()), body(c));
    }

    @Test
    public void servesABoundedRangeWithMatchingBytes() throws Exception {
        HttpURLConnection c = get("/f/" + encoded(bigFile.getCanonicalPath()), "bytes=1000000-1000999");
        assertEquals(206, c.getResponseCode());
        assertEquals("bytes 1000000-1000999/" + bigFile.length(), c.getHeaderField("Content-Range"));
        byte[] got = body(c);
        assertEquals(1000, got.length);
        assertArrayEquals(slice(1000000, 1000), got);
    }

    @Test
    public void capsAnOpenEndedRangeAtTheScaledCap() throws Exception {
        HttpURLConnection c = get("/f/" + encoded(bigFile.getCanonicalPath()), "bytes=0-");
        assertEquals(206, c.getResponseCode());
        long cap = FilesServer.replyCapFor(bigFile.length());
        assertEquals(String.valueOf(cap), c.getHeaderField("Content-Length"));
        assertEquals("bytes 0-" + (cap - 1) + "/" + bigFile.length(), c.getHeaderField("Content-Range"));
        assertArrayEquals(slice(0, (int) cap), body(c));
    }

    @Test
    public void answersABoundedRangeExactlyAsAsked() throws Exception {
        // hls.js asks bounded ranges (bytes=A-B) sized by the playlist's fragments; capping those
        // would hand it a truncated fragment it only warns about and demuxes short. Exact answer.
        HttpURLConnection c = get("/f/" + encoded(bigFile.getCanonicalPath()), "bytes=100000-9999999");
        assertEquals(206, c.getResponseCode());
        long expectEnd = bigFile.length() - 1; // the asked end is clamped to the file
        assertEquals(String.valueOf(expectEnd - 100000 + 1), c.getHeaderField("Content-Length"));
        assertEquals("bytes 100000-" + expectEnd + "/" + bigFile.length(), c.getHeaderField("Content-Range"));
        byte[] got = body(c);
        assertEquals(expectEnd - 100000 + 1, got.length);
        assertArrayEquals(slice(100000, (int) (expectEnd - 100000 + 1)), got);
    }

    @Test
    public void theMediaStacksFollowUpRequestAdvances() throws Exception {
        // The sequence a Chromium media element runs: bytes=0-, then bytes=N- from where the cap
        // stopped it. Every answer is at most MAX_REPLY_BYTES (the rest of the file can be less),
        // and no two answers may carry the same bytes.
        byte[] first = null;
        long next = 0;
        int i = 0;
        while (next < bigFile.length()) {
            HttpURLConnection c = get("/f/" + encoded(bigFile.getCanonicalPath()), "bytes=" + next + "-");
            assertEquals(206, c.getResponseCode());
            byte[] got = body(c);
            long expect = Math.min(FilesServer.replyCapFor(bigFile.length()), bigFile.length() - next);
            assertEquals("answer " + i + " length", expect, got.length);
            assertEquals(String.valueOf(expect), c.getHeaderField("Content-Length"));
            if (i == 0) first = got;
            else assertFalse("request " + i + " repeated the same window", java.util.Arrays.equals(first, got));
            assertArrayEquals(slice(next, (int) expect), got);
            next += expect;
            i++;
            if (i > 4) break; // two capped answers plus the short remainder is enough proof
        }
    }

    @Test
    public void aRangeDeepInAGigabyteScaleFileStaysExact() throws Exception {
        // A bounded window at the very end of the file - the seeked-range shape every fragment
        // past the first needs. The temp file is small but the byte-exactness is what matters;
        // >2 GiB offset arithmetic is covered by parsesAllThreeRangeFormsLongSafe above.
        HttpURLConnection c = get("/f/" + encoded(bigFile.getCanonicalPath()), "bytes=" + (bigFile.length() - 100) + "-");
        assertEquals(206, c.getResponseCode());
        byte[] got = body(c);
        assertEquals(100, got.length);
        assertArrayEquals(slice(bigFile.length() - 100, 100), got);
    }

    @Test
    public void rejectsPathsOutsideTheRoot() throws Exception {
        assertEquals(404, get("/f/" + encoded(new File(dir, "../outside.ts").getCanonicalPath()), null).getResponseCode());
        assertEquals(404, get("/f//etc/passwd", null).getResponseCode());
        assertEquals(404, get("/f/" + encoded("/data/local/tmp/secret.ts"), null).getResponseCode());
        assertEquals(404, get("/f/../../etc/passwd", null).getResponseCode());
    }

    @Test
    public void urlDecodingBringsBackSpacesAndUnicode() throws Exception {
        File named = new File(dir, "Title #2 — episode «1».ts");
        try (java.io.FileOutputStream out = new java.io.FileOutputStream(named)) { out.write(new byte[]{1, 2, 3}); }
        HttpURLConnection c = get("/f/" + encoded(named.getCanonicalPath()), null);
        assertEquals(200, c.getResponseCode());
        assertArrayEquals(new byte[]{1, 2, 3}, body(c));
    }

    @Test
    public void manyParallelConnectionsAllAnswer() throws Exception {
        // hls.js opens several fragment requests at once; a stalled accept loop would time out.
        int count = 12;
        CountDownLatch done = new CountDownLatch(count);
        AtomicInteger failures = new AtomicInteger();
        ExecutorService clients = Executors.newFixedThreadPool(count);
        for (int i = 0; i < count; i++) {
            final long offset = i * 100_000;
            clients.execute(() -> {
                try {
                    HttpURLConnection c = get("/f/" + encoded(bigFile.getCanonicalPath()), "bytes=" + offset + "-" + (offset + 99_999));
                    if (c.getResponseCode() != 206 || body(c).length != 100_000) failures.incrementAndGet();
                } catch (IOException e) {
                    failures.incrementAndGet();
                } finally {
                    done.countDown();
                }
            });
        }
        assertTrue(done.await(30, TimeUnit.SECONDS));
        clients.shutdownNow();
        assertEquals(0, failures.get());
    }

    // ---- APK source images (the /_hibiki/image route) -------------------------------------------

    // The fetch is swapped for a canned answer, so the route is tested without the network; the
    // body is built by hand because ResponseBody's factories moved between okhttp lines.
    private static okhttp3.ResponseBody responseBody(byte[] bytes, String type) {
        final okhttp3.MediaType media = okhttp3.MediaType.parse(type);
        return new okhttp3.ResponseBody() {
            @Override public okhttp3.MediaType contentType() { return media; }
            @Override public long contentLength() { return bytes.length; }
            @Override public okio.BufferedSource source() { return new okio.Buffer().write(bytes); }
        };
    }

    private static okhttp3.Response fakeResponse(int code, byte[] bytes, String type) {
        return new okhttp3.Response.Builder()
            .request(new okhttp3.Request.Builder().url("https://cdn.test/page.webp").build())
            .protocol(okhttp3.Protocol.HTTP_1_1)
            .code(code).message("Status")
            // okhttp does not derive the header from the body; the proxy reads the header.
            .header("Content-Type", type)
            .body(responseBody(bytes, type))
            .build();
    }

    @Test
    public void imageRouteServesAFetchedPageOverTheSocket() throws Exception {
        byte[] page = new byte[4096];
        for (int i = 0; i < page.length; i++) page[i] = (byte) (i * 7);
        okhttp3.Request[] seen = new okhttp3.Request[1];
        app.hibiki.apk.ApkImageProxy.Fetcher original = app.hibiki.apk.ApkImageProxy.INSTANCE.getFetcher();
        app.hibiki.apk.ApkImageProxy.INSTANCE.setFetcher(request -> {
            seen[0] = request;
            return fakeResponse(200, page, "image/webp; charset=binary");
        });
        try {
            HttpURLConnection c = get("/_hibiki/image?u=" + java.net.URLEncoder.encode("https://cdn.test/page.webp", "UTF-8"), null);
            assertEquals(200, c.getResponseCode());
            assertEquals("image/webp", c.getHeaderField("Content-Type"));
            assertEquals(String.valueOf(page.length), c.getHeaderField("Content-Length"));
            assertEquals("max-age=86400", c.getHeaderField("Cache-Control"));
            assertEquals("*", c.getHeaderField("Access-Control-Allow-Origin"));
            assertArrayEquals(page, body(c));
            // The URL the WebView was given is the URL fetched - nothing re-encoded on the way.
            assertEquals("https://cdn.test/page.webp", seen[0].url().toString());
        } finally {
            app.hibiki.apk.ApkImageProxy.INSTANCE.setFetcher(original);
        }
    }

    @Test
    public void imageRoutePassesTheUpstreamFailureThrough() throws Exception {
        app.hibiki.apk.ApkImageProxy.Fetcher original = app.hibiki.apk.ApkImageProxy.INSTANCE.getFetcher();
        app.hibiki.apk.ApkImageProxy.INSTANCE.setFetcher(request -> fakeResponse(403, new byte[0], "text/plain"));
        try {
            HttpURLConnection c = get("/_hibiki/image?u=" + java.net.URLEncoder.encode("https://cdn.test/page.webp", "UTF-8"), null);
            assertEquals(403, c.getResponseCode());
            assertEquals(0, body(c).length);
        } finally {
            app.hibiki.apk.ApkImageProxy.INSTANCE.setFetcher(original);
        }
    }

    @Test
    public void imageRouteRefusesANonWebTarget() throws Exception {
        // file:// and friends must never become a fetch - the reader's pages are web addresses.
        HttpURLConnection c = get("/_hibiki/image?u=" + java.net.URLEncoder.encode("file:///data/local/tmp/secret", "UTF-8"), null);
        assertEquals(400, c.getResponseCode());
    }

    @Test
    public void wrapPointsAtAWebPictureThroughTheRoute() {
        // No loopback server instance in a unit test (the static is only set by FilesServer.start),
        // so wrap falls back to the relative intercepted path; the query is encoded either way.
        String wrapped = app.hibiki.apk.ApkImageProxy.wrap("apkm:912", "https://cdn.test/a b/001.webp");
        assertEquals("/_hibiki/image?s=apkm%3A912&u=https%3A%2F%2Fcdn.test%2Fa%20b%2F001.webp", wrapped);
        // Not a web address: left exactly as it came (a downloaded chapter's file path, say).
        assertEquals("/storage/emulated/0/Download/ch/001.webp", app.hibiki.apk.ApkImageProxy.wrap("apkm:912", "/storage/emulated/0/Download/ch/001.webp"));
        assertNull(app.hibiki.apk.ApkImageProxy.wrap("apkm:912", null));
    }

    /** The JS side's encodeFilePath (bootstrap.ts), mirrored: what actually arrives at the server. */
    private static String encoded(String path) {
        StringBuilder out = new StringBuilder();
        for (byte b : path.getBytes(StandardCharsets.UTF_8)) {
            char c = (char) (b & 0xff);
            if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '/' || c == '_' || c == '-' || c == '.') out.append(c);
            else out.append(String.format(Locale.ROOT, "%%%02x", b & 0xff));
        }
        return out.toString();
    }
}
