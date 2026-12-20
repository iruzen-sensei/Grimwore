package app.hibiki;

import android.content.Context;
import android.net.Uri;
import android.webkit.MimeTypeMap;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * /_capacitor_file_/<path> - the app's own files handed to the WebView: downloaded episodes and
 * their subtitles, the profile banner, APK source icons. Capacitor's handler for the same paths
 * (WebViewLocalServer.handleLocalRequest) answers every Range request with a 206 that names the
 * requested offsets in Content-Range while streaming the file from byte 0, so the media stack's
 * range reads (an MP4's moov at the end, every seek) received misaligned bytes and playback of a
 * downloaded episode never started; and when a file's type isn't in the platform's name table,
 * its stream-based MIME guess consumes the stream's first bytes before handing it over, so even a
 * plain full-file read arrived short. This serves the same paths properly: a real 206 with the
 * stream seeked to the first requested byte and Content-Range/Content-Length that match it, MIME
 * decided by extension without touching the stream. Only paths under the app's private storage
 * are answered here - anything else returns null and falls through to Capacitor's own handler,
 * unchanged. Runs on WebView's IO threads, so blocking here is allowed.
 */
final class LocalFiles {

    /** Capacitor's prefix for file serving (Bridge.CAPACITOR_FILE_START), spelled out to stay decoupled. */
    static final String PATH_PREFIX = "/_capacitor_file_";

    static WebResourceResponse handle(WebResourceRequest request, Context context) {
        Uri url = request.getUrl();
        String path = url.getPath();
        if (path == null || !path.startsWith(PATH_PREFIX)) return null;
        String realPath = path.substring(PATH_PREFIX.length());

        File file;
        try {
            file = resolve(realPath, context);
        } catch (IOException e) {
            return null;
        }
        if (file == null) return null;
        if (!file.isFile()) return notFound();

        long size = file.length();
        if (size == 0) return response(mimeOf(file), encodingOf(file), 200, "OK", emptyHeaders(size), new ByteArrayInputStream(new byte[0]));

        String range = header(request, "Range");
        long[] bounds = parseRange(range, size);
        if (bounds == RANGE_NOT_SATISFIABLE) return rangeNotSatisfiable(size);

        try {
            FileInputStream stream = new FileInputStream(file);
            if (bounds != null) stream.getChannel().position(bounds[0]);
            long start = bounds == null ? 0 : bounds[0];
            long end = bounds == null ? size - 1 : bounds[1];
            Map<String, String> headers = new HashMap<>();
            headers.put("Accept-Ranges", "bytes");
            headers.put("Content-Length", String.valueOf(end - start + 1));
            if (bounds != null) headers.put("Content-Range", "bytes " + start + "-" + end + "/" + size);
            return new WebResourceResponse(mimeOf(file), encodingOf(file), bounds == null ? 200 : 206,
                bounds == null ? "OK" : "Partial Content", headers, stream);
        } catch (IOException e) {
            return notFound();
        }
    }

    /** A requested path resolved to a file inside the app's private storage, or null (not ours).
     * Package-visible: FilesServer confines its loopback answers the same way. */
    static File resolve(String realPath, Context context) throws IOException {
        File file = new File(realPath).getCanonicalFile();
        // The app's own storage only (downloads, profile, APK icons all live under filesDir).
        // A path that escapes it - or one that cannot be resolved - is not ours to serve.
        if (!file.getPath().startsWith(context.getFilesDir().getCanonicalPath() + File.separator)) return null;
        return file;
    }

    /** Package-visible for FilesServer, which answers the same headers over real HTTP. */
    static String mimeOfPublic(File file) { return mimeOf(file); }

    /** Package-visible for FilesServer: the same three Range forms, the same long math. */
    static long[] parseRangePublic(String range, long size) { return parseRange(range, size); }

    static long[] rangeNotSatisfiableSentinel() { return RANGE_NOT_SATISFIABLE; }

    /** {@code bytes=start-end}, {@code bytes=start-} or {@code bytes=-suffix}; null when absent or
     * unparseable (then the whole file is served), RANGE_NOT_SATISFIABLE when beyond the file. */
    private static final long[] RANGE_NOT_SATISFIABLE = new long[0];

    private static long[] parseRange(String range, long size) {
        if (range == null || !range.startsWith("bytes=") || range.contains(",")) return null;
        String spec = range.substring("bytes=".length()).trim();
        int dash = spec.indexOf('-');
        if (dash < 0) return null;
        String from = spec.substring(0, dash).trim();
        String to = spec.substring(dash + 1).trim();
        try {
            if (!from.isEmpty()) {
                long start = Long.parseLong(from);
                if (start >= size) return RANGE_NOT_SATISFIABLE;
                long end = to.isEmpty() ? size - 1 : Math.min(Long.parseLong(to), size - 1);
                return start <= end ? new long[] {start, end} : RANGE_NOT_SATISFIABLE;
            }
            if (!to.isEmpty()) {
                long suffix = Long.parseLong(to);
                if (suffix <= 0) return RANGE_NOT_SATISFIABLE;
                return new long[] {Math.max(0, size - suffix), size - 1};
            }
        } catch (NumberFormatException e) {
            // Fall through: an unparsable range is served as a plain full response.
        }
        return null;
    }

    /** The extensions a downloaded episode and the app's own pictures arrive in. Decided by name
     * alone - probing the stream would consume its first bytes, which is exactly the bug this
     * class exists to fix. */
    private static String mimeOf(File file) {
        String name = file.getName().toLowerCase(Locale.ROOT);
        if (name.endsWith(".ts")) return "video/mp2t";
        if (name.endsWith(".mp4") || name.endsWith(".m4v") || name.endsWith(".m4s")) return "video/mp4";
        if (name.endsWith(".aac")) return "audio/aac";
        if (name.endsWith(".vtt")) return "text/vtt";
        if (name.endsWith(".png")) return "image/png";
        if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
        if (name.endsWith(".webp")) return "image/webp";
        if (name.endsWith(".gif")) return "image/gif";
        if (name.endsWith(".svg")) return "image/svg+xml";
        int dot = name.lastIndexOf('.');
        if (dot >= 0) {
            String guessed = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(dot + 1));
            if (guessed != null) return guessed;
        }
        return "application/octet-stream";
    }

    private static String encodingOf(File file) {
        return file.getName().toLowerCase(Locale.ROOT).endsWith(".vtt") ? "utf-8" : null;
    }

    private static String header(WebResourceRequest request, String name) {
        Map<String, String> headers = request.getRequestHeaders();
        if (headers == null) return null;
        String value = headers.get(name);
        if (value != null) return value;
        for (Map.Entry<String, String> header : headers.entrySet()) {
            if (header.getKey().equalsIgnoreCase(name)) return header.getValue();
        }
        return null;
    }

    private static Map<String, String> emptyHeaders(long size) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Accept-Ranges", "bytes");
        headers.put("Content-Length", String.valueOf(size));
        return headers;
    }

    private static WebResourceResponse response(String mime, String encoding, int status, String reason, Map<String, String> headers, java.io.InputStream body) {
        return new WebResourceResponse(mime, encoding, status, reason, headers, body);
    }

    private static WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<>(), new ByteArrayInputStream(new byte[0]));
    }

    private static WebResourceResponse rangeNotSatisfiable(long size) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Content-Range", "bytes */" + size);
        return new WebResourceResponse("text/plain", "utf-8", 416, "Range Not Satisfiable", headers, new ByteArrayInputStream(new byte[0]));
    }

    private LocalFiles() {}
}
