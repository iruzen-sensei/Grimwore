package app.hibiki;

import android.net.Uri;
import android.util.Log;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import fi.iki.elonen.NanoHTTPD;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import okhttp3.Request;
import okhttp3.Response;

/**
 * /_hibiki/stream?sid=SESSION&amp;u=UPSTREAM - the Android counterpart of desktop's playerHeaders.ts
 * (inject Referer/User-Agent the page itself may not set) and playerStream.ts (follow CDN redirects
 * outside the page, so the player never sees a cross-origin redirect). The final upstream URL goes
 * back as X-Hibiki-Final-Url for hls.js's relative-URL resolution.
 *
 * Two ways the player reaches a stream, on purpose (the same shape as apk/ApkImageProxy): the
 * loopback FilesServer when it is up - a real http://127.0.0.1 response goes through the ordinary
 * network stack, where the media element and hls.js's XHR loader both behave; the WebView's
 * interceptor as the fallback when that server could not start. Interception is the wrong pipe for
 * media at scale (see FilesServer's header: every request parks one of WebView's few request
 * threads for the whole fetch, so a seek's fragment queues behind whatever else is intercepting,
 * and Chromium's intercepted-response pipe misbehaves for large media - the re-sent Range request
 * class behind Chromium issue 40739128, which users see as a seek that never finishes or a
 * crashed renderer). Everything after the fetch is shared: [fetch] is the one place headers are
 * chosen, redirects followed and failures shaped.
 */
final class StreamProxy {

    private static final String TAG = "HibikiStream";
    static final String PATH = "/_hibiki/stream";
    private static final ConcurrentHashMap<String, Map<String, String>> sessions = new ConcurrentHashMap<>();

    /** The fetch itself, as a seam so tests can answer without the network. */
    interface Fetcher {
        Response run(Request request) throws java.io.IOException;
    }

    private static volatile Fetcher fetcher = new Fetcher() {
        @Override public Response run(Request request) throws java.io.IOException {
            return Http.client.newCall(request).execute();
        }
    };

    /** Tests answer through this instead of the network. */
    static void setFetcher(Fetcher replacement) {
        fetcher = replacement;
    }

    /** Logging seam: android.util.Log on the device, silent in JVM unit tests - where Log is a
     *  not-mocked stub whose every call throws, which would turn a passing fetch into a crash. */
    interface Logger {
        void debug(String tag, String line);
        void warn(String tag, String line, Throwable error);
    }

    private static volatile Logger logger = new Logger() {
        @Override public void debug(String tag, String line) { Log.d(tag, line); }
        @Override public void warn(String tag, String line, Throwable error) { Log.w(tag, line, error); }
    };

    /** Tests silence logging through this. */
    static void setLogger(Logger replacement) {
        logger = replacement;
    }

    static String register(Map<String, String> headers) {
        String sid = UUID.randomUUID().toString();
        sessions.put(sid, headers);
        return sid;
    }

    static void unregister(String sid) {
        sessions.remove(sid);
    }

    /** A fetched stream in the shape both serving paths answer from. */
    private static final class Answer {
        final int code;
        final String reason;
        final String mime;
        final Map<String, String> headers;
        final InputStream body;
        /** -1 when the length is not known ahead (chunked). */
        final long length;

        Answer(int code, String reason, String mime, Map<String, String> headers, InputStream body, long length) {
            this.code = code;
            this.reason = reason;
            this.mime = mime;
            this.headers = headers;
            this.body = body;
            this.length = length;
        }
    }

    private static Answer plain(int code, String reason, String message) {
        Map<String, String> headers = new HashMap<>();
        headers.put("X-Hibiki-Error", message.replaceAll("[\\r\\n]+", " "));
        return new Answer(code, reason, "text/plain", headers,
            new ByteArrayInputStream(message.getBytes(StandardCharsets.UTF_8)),
            0);
    }

    /** One stream fetched the way the session says: its headers (a User-Agent of the host's own
     *  when the session carries none), the player's Range when it sent one, redirects followed. */
    private static Answer fetch(String sid, String upstream, String rangeHeader) {
        if (upstream == null || sid == null) return plain(400, "Bad Request", "unknown stream session");
        Map<String, String> session = sessions.get(sid);
        if (session == null) return plain(400, "Bad Request", "unknown stream session");

        Request.Builder builder = new Request.Builder().url(upstream);
        boolean hasUserAgent = false;
        for (Map.Entry<String, String> header : session.entrySet()) {
            builder.header(header.getKey(), header.getValue());
            if (header.getKey().equalsIgnoreCase("User-Agent")) hasUserAgent = true;
        }
        if (!hasUserAgent) builder.header("User-Agent", Http.DEFAULT_USER_AGENT);
        if (rangeHeader != null && !rangeHeader.isEmpty()) builder.header("Range", rangeHeader);

        try {
            Response response = fetcher.run(builder.build());
            Map<String, String> headers = new HashMap<>();
            for (String name : new String[] { "Content-Type", "Content-Length", "Content-Range", "Accept-Ranges" }) {
                String value = response.header(name);
                if (value != null) headers.put(name, value);
            }
            // The request OkHttp actually made, after any redirects - what hls.js resolves
            // relative playlist and segment URLs against (see streamProxy.ts).
            headers.put("X-Hibiki-Final-Url", response.request().url().toString());
            headers.put("Access-Control-Allow-Origin", "*");
            String contentType = response.header("Content-Type", "application/octet-stream");
            String mime = contentType.split(";")[0].trim();
            String reason = response.message().isEmpty() ? "OK" : response.message();
            logger.debug(TAG, response.code() + " " + upstream + " -> " + response.request().url());
            return new Answer(response.code(), reason, mime, headers, response.body().byteStream(),
                response.body().contentLength());
        } catch (Exception e) {
            logger.warn(TAG, "failed " + upstream, e);
            return plain(502, "Bad Gateway", String.valueOf(e));
        }
    }

    /** The interceptor's fallback shape: a WebResourceResponse, built on the shared fetch. */
    static WebResourceResponse handle(WebResourceRequest request) {
        Uri url = request.getUrl();
        Answer answer = fetch(url.getQueryParameter("sid"), url.getQueryParameter("u"),
            request.getRequestHeaders().get("Range"));
        return new WebResourceResponse(answer.mime, null, answer.code, answer.reason, answer.headers, answer.body);
    }

    /** The loopback server's shape: a NanoHTTPD response, built on the same fetch. */
    static NanoHTTPD.Response serve(String sid, String upstream, String rangeHeader) {
        Answer answer = fetch(sid, upstream, rangeHeader);
        NanoHTTPD.Response.Status status = NanoHTTPD.Response.Status.lookup(answer.code);
        if (status == null) status = NanoHTTPD.Response.Status.INTERNAL_ERROR;
        NanoHTTPD.Response response = answer.length >= 0
            ? NanoHTTPD.newFixedLengthResponse(status, answer.mime, answer.body, answer.length)
            : NanoHTTPD.newChunkedResponse(status, answer.mime, answer.body);
        for (Map.Entry<String, String> header : answer.headers.entrySet()) {
            response.addHeader(header.getKey(), header.getValue());
        }
        return response;
    }

    private StreamProxy() {}
}
