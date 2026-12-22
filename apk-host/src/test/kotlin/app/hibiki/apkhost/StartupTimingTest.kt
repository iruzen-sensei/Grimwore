package app.hibiki.apkhost

import java.io.File
import kotlin.test.Test
import kotlin.test.assertTrue

/**
 * The startup contract the application depends on: constructing the host (what happens before
 * the process prints READY) must not wait for extensions to convert, while the first request
 * that needs them does. A converter-version bump re-converts every installed extension, which
 * on a real machine takes far longer than the application's startup timeout - the process
 * being ready must not depend on that work finishing.
 */
class StartupTimingTest {
    private val apkDir = System.getProperty("apk.samples")?.let(::File)
        ?: File("../.tmp/extension-abi/apk-yuzono")
    private val apks = apkDir.listFiles { f -> f.extension == "apk" }.orEmpty().sortedBy { it.name }

    @Test
    fun `construction does not wait for conversion`() {
        if (apks.isEmpty()) { println("no fixtures, skipping"); return }
        // Install once (this run converts at the current converter version and caches the jars).
        val data = File("build/startup-timing").apply { deleteRecursively(); mkdirs() }
        val setup = ApkHost(data)
        setup.awaitLoaded()
        for (apk in apks) setup.install(File(data, "in-${apk.name}").also { apk.copyTo(it) }, null)
        assertTrue(setup.registry.extensions().isNotEmpty(), "the fixtures should have installed")

        // The user's situation after a converter-version update: everything installed, the
        // conversion cache stale. Constructing must be near-instant; the load is what takes.
        for (jar in File(data, "converted").listFiles() ?: emptyArray()) jar.delete()
        val builtAt = System.currentTimeMillis()
        val host = ApkHost(data)
        val builtIn = System.currentTimeMillis() - builtAt
        val loadedAt = System.currentTimeMillis()
        host.awaitLoaded()
        val loadedIn = System.currentTimeMillis() - loadedAt
        println("STARTUP-TIMING constructed in $builtIn ms, first load in $loadedIn ms (${host.registry.extensions().size} extensions)")
        assertTrue(builtIn < 2_000, "constructing ApkHost must not wait for conversions (took $builtIn ms)")
        assertTrue(host.registry.extensions().isNotEmpty(), "the load should have brought the extensions up")
        data.deleteRecursively()
    }
}
