package app.hibiki;

import android.content.Context;
import fi.iki.elonen.NanoHTTPD;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicReference;

/**
 * A real HTTP file server on 127.0.0.1, for the app's own downloaded episodes.
 *
 * Why a real server when LocalFiles already answers /_capacitor_file_/ from shouldInterceptRequest:
 * Chromium's WebView runs intercepted responses through a different pipe than network ones, and
 * that pipe breaks video at scale - the media element's open-ended Range requests (bytes=N-) are
 * re-sent endlessly or answered with a misaligned stream, and a >1 GB response is buffered whole
 * rather than streamed (the failure class behind Chromium issue 40739128, reported by every
 * WebView app that serves media through interception). A genuine http://127.0.0.1 response goes
 * through the ordinary network stack, where the media element and hls.js's XHR loader both
 * behave. Traffic never leaves the device, and network_security_config already permits cleartext
 * to 127.0.0.1 for the sync feature's loopback.
 *
 * Every Range answer is capped at MAX_REPLY_BYTES even when the client asked for more: the media
 * stack then advances with its next bounded request instead of pulling the rest of a 2 GB file in
 * one response, so a downloaded movie streams in small pieces however it is played - the same cap
 * another WebView media server needed in the field reports behind that Chromium issue. Range
 * parsing is long-safe end to end; only single ranges are honoured, a multi-range request gets
 * the plain whole-file answer (rare, and correct).
 *
 * Built on NanoHTTPD, which the APK sources already ship (extensions-lib's local stream server
 * resolves it from the host): no new dependency, no extra APK weight, and a request parser this
 * app has been shipping all along.
 */
public final class FilesServer extends NanoHTTPD {

    /** Loopback port, fixed so an exported URL stays valid for the app's lifetime. */
    static final int PORT = 48655;
    /** The least any capped Range reply carries: three megabytes. */
    static final long MAX_REPLY_BYTES = 3 * 1024 * 1024;
    /** The most any capped reply carries. Above this a reply stops paying for itself: the
     *  media stack's per-request work, not the byte count, is what a far seek waits on. */
    static final long MAX_REPLY_CEILING = 16 * 1024 * 1024;

    /** The cap a file of `size` streams in: one fortieth of it, clamped between floor and
     *  ceiling. A 2 GB download answers in 16 MB pieces; a 120 MB episode in 3 MB ones. The
     *  floor keeps small files from uselessly tiny replies, the ceiling keeps every reply
     *  bounded - the whole-file failure this server exists to avoid stays avoided, while a
     *  far seek into a large download needs a handful of round trips instead of dozens. */
    static long replyCapFor(long size) {
        long scaled = size / 40;
        return Math.max(MAX_REPLY_BYTES, Math.min(MAX_REPLY_CEILING, scaled));
    }

    private static final AtomicReference<FilesServer> server = new AtomicReference<>();

    /** Starts the server once (first call wins); later calls do nothing. */
    static void start(Context context) {
        if (server.get() != null) return;
        FilesServer started = new FilesServer(context.getApplicationContext());
        try {
            started.start(NanoHTTPD.SOCKET_READ_TIMEOUT, false);
        } catch (IOException e) {
            // Without the server the app still works: file URLs fall back to LocalFiles'
            // intercepted serving (HibikiFilesPlugin.fileUrl answers null there).
            return;
        }
        if (!started.isAlive()) return;
        server.compareAndSet(null, started);
    }

    private final File root;

    private FilesServer(Context context) {
        super("127.0.0.1", PORT);
        this.root = context.getFilesDir();
    }

    /** Package-visible for tests: serves `root`'s contents the way the app's own storage is served. */
    FilesServer(File root) throws IOException {
        super("127.0.0.1", 0);
        this.root = root;
        start(NanoHTTPD.SOCKET_READ_TIMEOUT, false);
    }

    /** The URL `path`'s bytes are served at, or null while the server could not start. */
    static String fileUrl(String path) {
        return server.get() == null ? null : urlFor(path);
    }

    /** The base every loopback-served URL grows from ("http://127.0.0.1:&lt;port&gt;"), or null while
     *  the server could not start - apk/ApkImageProxy then falls back to intercepted serving. */
    public static String urlBase() {
        return server.get() == null ? null : "http://127.0.0.1:" + PORT;
    }

    /** `path` as a /f/… URL: everything but a safe ASCII subset percent-encoded per byte, the
     * same alphabet the JS side encodes with (bootstrap.ts's encodeFilePath), so any title or
     * episode name survives as one URL and decodes back exactly. Package-visible for tests. */
    static String urlFor(String path) {
        StringBuilder encoded = new StringBuilder("http://127.0.0.1:").append(PORT).append("/f");
        for (byte b : path.getBytes(java.nio.charset.StandardCharsets.UTF_8)) {
            char c = (char) (b & 0xff);
            if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
                || c == '/' || c == '_' || c == '-' || c == '.') encoded.append(c);
            else encoded.append(String.format(Locale.ROOT, "%%%02x", b & 0xff));
        }
        return encoded.toString();
    }

    @Override
    public Response serve(IHTTPSession session) {
        Method method = session.getMethod();
        if (method != Method.GET && method != Method.HEAD) {
            return newFixedLengthResponse(Response.Status.METHOD_NOT_ALLOWED, "text/plain", "");
        }
        // APK sources' pictures: the same loopback-this-server-exists-for treatment as episodes.
        // A manga chapter's pages load five and six at a time; through shouldInterceptRequest each
        // one parks a WebView request thread for the whole network fetch, and beside the extension
        // workers' bridge calls that pool starves - the reader stops fetching everything. Here each
        // request gets one of NanoHTTPD's own threads, and the WebView's stay free.
        if (session.getUri().startsWith(app.hibiki.apk.ApkImageProxy.PATH)) {
            return app.hibiki.apk.ApkImageProxy.serve(param(session, "s"), param(session, "u"));
        }
        // The player's stream proxy: the same loopback-this-server-exists-for treatment. Every
        // segment of a stream, five and six at a time beside the pages and the extension bridge,
        // went through shouldInterceptRequest - each parking one of WebView's few request threads
        // for the whole network fetch, so a seek's fragment queued behind whatever else was
        // intercepting, and the intercepted pipe itself misbehaves for media at scale (the re-sent
        // Range class behind Chromium issue 40739128: a seek that never finishes, a crashed
        // renderer). Here each request gets one of NanoHTTPD's own threads, off WebView's.
        if (session.getUri().startsWith(StreamProxy.PATH)) {
            return StreamProxy.serve(param(session, "sid"), param(session, "u"),
                session.getHeaders().get("range"));
        }
        // getUri() already percent-decodes; the JS side's encodeFilePath round-trips through it.
        File file = resolve(session.getUri());
        if (file == null || !file.isFile()) {
            return newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "");
        }
        long size = file.length();
        long[] bounds = LocalFiles.parseRangePublic(session.getHeaders().get("range"), size);
        if (bounds == LocalFiles.rangeNotSatisfiableSentinel()) {
            Response unsatisfiable = newFixedLengthResponse(Response.Status.RANGE_NOT_SATISFIABLE, "text/plain", "");
            unsatisfiable.addHeader("Content-Range", "bytes */" + size);
            return unsatisfiable;
        }
        long start = bounds == null ? 0 : bounds[0];
        long end = bounds == null ? size - 1 : bounds[1];
        // The cap that lets a WebView media element stream: its requests are open-ended (bytes=N-)
        // or suffix-shaped, and answering those with the whole rest of a 2 GB file is what the
        // media stack handles badly. Capped 206s make it advance with its next bounded request.
        // Bounded ranges (bytes=A-B, both numbers - what hls.js's loader sends, and what the
        // playlist's fragments are sized by) are answered exactly as asked: capping those would
        // hand hls.js a truncated fragment it only warns about (XhrLoader's "payload length does
        // not match requested Range") and demuxes short. A request without any Range is answered
        // whole as well - a short 200 would tell the client the resource itself is smaller than
        // it is, and the media element sizes the video by it.
        if (bounds != null && openEnded(session.getHeaders().get("range")) && end - start + 1 > replyCapFor(size)) {
            end = start + replyCapFor(size) - 1;
        }
        long length = end - start + 1;

        Response.IStatus status = bounds == null ? Response.Status.OK : Response.Status.PARTIAL_CONTENT;
        Response response;
        if (method == Method.HEAD) {
            response = newFixedLengthResponse(status, LocalFiles.mimeOfPublic(file),
                new java.io.ByteArrayInputStream(new byte[0]), 0);
        } else {
            FileInputStream body;
            try {
                body = new FileInputStream(file);
                if (bounds != null) body.getChannel().position(start);
            } catch (IOException e) {
                return newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "");
            }
            // NanoHTTPD closes the stream once the response is done.
            response = newFixedLengthResponse(status, LocalFiles.mimeOfPublic(file), body, length);
        }
        response.addHeader("Accept-Ranges", "bytes");
        // Content-Length comes from newFixedLengthResponse's own count; setting it again would
        // send the header twice.
        if (bounds != null) response.addHeader("Content-Range", "bytes " + start + "-" + end + "/" + size);
        // Nothing here is cacheable, and the media stack re-asks anyway.
        response.addHeader("Cache-Control", "no-store");
        // The page runs at https://localhost while this server is http://127.0.0.1 - cross-origin
        // to the WebView, so its XHRs (hls.js's fragment loads) need this to read the answers.
        // Range is a CORS-safelisted request header for media requests, so no preflight ever comes.
        response.addHeader("Access-Control-Allow-Origin", "*");
        return response;
    }

    /** One decoded query parameter's first value, or null. */
    private static String param(IHTTPSession session, String name) {
        java.util.List<String> values = session.getParameters().get(name);
        return values == null || values.isEmpty() ? null : values.get(0);
    }

    /** Whether a Range header asks for "the rest of the file from N" (or a suffix) rather than a
     * bounded window - the media element's shape, as opposed to hls.js's bounded one. */
    private static boolean openEnded(String range) {
        if (range == null) return false;
        String spec = range.trim();
        return spec.endsWith("-") || spec.contains("=-");
    }

    /** /f/&lt;path&gt; confined to `root`, or null. The URI is already decoded by NanoHTTPD, so
     * this is exactly one decode after the JS side's one encode. */
    private File resolve(String uri) {
        if (uri == null || uri.length() < 3 || !uri.startsWith("/f/")) return null;
        // After "/f" comes the absolute path itself ("/f/data/…"): substring(2) keeps its leading
        // slash. A "/f//data/…" (double slash, as some clients send) canonicalizes to the same
        // file, so both spellings resolve; substring(3) would eat the slash and turn the path
        // relative - exactly the 404 the first end-to-end run caught.
        String path = uri.substring(2);
        if (path.contains("..")) return null;
        try {
            File file = new File(path).getCanonicalFile();
            String rootPath = root.getCanonicalPath() + File.separator;
            return file.getPath().startsWith(rootPath) ? file : null;
        } catch (IOException e) {
            return null;
        }
    }
}
