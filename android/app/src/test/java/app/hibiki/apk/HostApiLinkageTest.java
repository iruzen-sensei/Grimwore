package app.hibiki.apk;

import static org.junit.Assert.*;

import org.junit.Test;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Everything an extension's dex resolves from the host app rather than bundling itself (the
 * Aniyomi/Mihon compileOnly contract). The app's own code never touches most of these, so a
 * wrong pin or a dropped dependency only surfaces at source load on a phone, as a LinkageError
 * like "Failed resolution of: Lokhttp3/brotli/Brotli" - which is exactly what shipping
 * okhttp-brotli 4.12 (BrotliInterceptor only) against okhttp core 5.x (whose template
 * extensions reference the 5.x okhttp3.brotli.Brotli object) did. A class resolving here means
 * the artifact and version are on the classpath the dex loader will delegate to.
 */
public class HostApiLinkageTest {
    private static final Map<String, String> HOST_CLASSES = new LinkedHashMap<>();

    static {
        // OkHttp core, plus the side-modules the keiyoushi template wires into its client.
        HOST_CLASSES.put("okhttp3.OkHttpClient", "okhttp core");
        HOST_CLASSES.put("okhttp3.brotli.Brotli", "okhttp-brotli 5.x (4.12 ships only BrotliInterceptor)");
        HOST_CLASSES.put("okhttp3.brotli.BrotliInterceptor", "okhttp-brotli, 4.x-era extensions");
        HOST_CLASSES.put("okhttp3.dnsoverhttps.DnsOverHttps", "okhttp-dnsoverhttps");
        HOST_CLASSES.put("okhttp3.zstd.Zstd", "okhttp-zstd (the template's CompressionInterceptor)");
        // The Brotli decoder itself, as a transitive of okhttp-brotli.
        HOST_CLASSES.put("org.brotli.dec.BrotliInputStream", "org.brotli:dec");
        // The rest of what an extension's source class resolves when the loader runs it.
        // injekt: the fork's Injekt is a top-level PROPERTY (getInjekt()/setInjekt() on InjektKt),
        // not a class - extension bytecode calls those accessors and then InjektScope's methods.
        HOST_CLASSES.put("uy.kohesive.injekt.InjektKt", "injekt-core, the Injekt property accessors");
        HOST_CLASSES.put("uy.kohesive.injekt.api.InjektScope", "injekt-api, what the Injekt property holds");
        HOST_CLASSES.put("rx.Observable", "rxjava 1.x");
        HOST_CLASSES.put("kotlinx.serialization.json.Json", "kotlinx-serialization-json");
        // org.nanohttpd is the Maven group; the package is the original fi.iki.elonen.
        HOST_CLASSES.put("fi.iki.elonen.NanoHTTPD", "nanohttpd (extensions-lib HttpServer)");
        HOST_CLASSES.put("org.jsoup.Jsoup", "jsoup");
    }

    @Test
    public void everyHostClassAnExtensionCanResolveIsPresent() {
        StringBuilder missing = new StringBuilder();
        for (Map.Entry<String, String> entry : HOST_CLASSES.entrySet()) {
            try {
                Class.forName(entry.getKey(), false, HostApiLinkageTest.class.getClassLoader());
            } catch (ClassNotFoundException error) {
                missing.append("\n  ").append(entry.getKey()).append(" (").append(entry.getValue()).append(")");
            }
        }
        assertTrue("The host app does not provide:" + missing, missing.length() == 0);
    }
}
