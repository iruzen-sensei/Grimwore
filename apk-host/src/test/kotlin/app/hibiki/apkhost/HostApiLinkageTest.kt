package app.hibiki.apkhost

import org.junit.jupiter.api.Test
import kotlin.test.assertTrue

/**
 * Everything an extension's converted classes resolve from the host's classpath (the
 * Aniyomi/Mihon compileOnly contract). The host's own code never touches most of these, so a
 * wrong pin or a dropped dependency only surfaces at source load, as a LinkageError like
 * "Failed resolution of: Lokhttp3/brotli/Brotli" - which is exactly what okhttp-brotli 4.12
 * (BrotliInterceptor only) against okhttp 5.x core did on the Android side. A class resolving
 * here means the artifact and version are on the classpath the extension loader delegates to.
 */
class HostApiLinkageTest {
    private val hostClasses = linkedMapOf(
        "okhttp3.OkHttpClient" to "okhttp core",
        "okhttp3.brotli.Brotli" to "okhttp-brotli 5.x (4.12 ships only BrotliInterceptor)",
        "okhttp3.brotli.BrotliInterceptor" to "okhttp-brotli, 4.x-era extensions",
        "okhttp3.dnsoverhttps.DnsOverHttps" to "okhttp-dnsoverhttps",
        "okhttp3.zstd.Zstd" to "okhttp-zstd (the template's CompressionInterceptor)",
        "org.brotli.dec.BrotliInputStream" to "org.brotli:dec (okhttp-brotli's decoder)",
        "uy.kohesive.injekt.InjektKt" to "injekt-core - the fork's Injekt is a top-level property (getInjekt()/setInjekt() on InjektKt), NOT a class; extension bytecode calls those accessors",
        "uy.kohesive.injekt.api.InjektScope" to "injekt-api - what the Injekt property holds and calls through",
        "rx.Observable" to "rxjava 1.x",
        "kotlinx.serialization.json.Json" to "kotlinx-serialization-json",
        "fi.iki.elonen.NanoHTTPD" to "nanohttpd (org.nanohttpd is the group id; the package is the original fi.iki.elonen)",
        "org.jsoup.Jsoup" to "jsoup",
    )

    @Test
    fun `every host class an extension can resolve is present`() {
        val missing = hostClasses.entries.mapNotNull { (name, what) ->
            try {
                Class.forName(name, false, javaClass.classLoader)
                null
            } catch (error: ClassNotFoundException) {
                "$name ($what)"
            }
        }
        assertTrue(missing.isEmpty(), "The host does not provide:\n  " + missing.joinToString("\n  "))
    }
}
