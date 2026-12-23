package app.hibiki.apkhost

import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertTrue

/**
 * Every extension in the sample collection (the Yuzono repository's, fetched by the extension ABI
 * check) goes through the whole offline path: read its manifest, install it, convert and load its
 * code, create its sources, read their settings and filters. Nothing here touches the network.
 * The report lands in build/samples-report.txt; the tests assert the shape of the result so a
 * regression in the stand-ins or the loader shows up as a number that moved.
 */
class SamplesTest {
    private val samples = System.getProperty("apk.samples")?.let(::File)?.takeIf(File::isDirectory)
    private val only = System.getProperty("apk.only")?.let(::Regex)
    private val apks = samples?.listFiles { f -> f.extension == "apk" && (only == null || only.containsMatchIn(f.name)) }.orEmpty().sortedBy { it.name }

    /**
     * Links AND initializes every class of the extension. Linking alone (listing methods) resolves
     * descriptors but never verifies method BODIES - the JVM does that when the class initializes
     * or the method first runs, so a constructor the verifier would reject (cinblue's Filter$Select
     * forwarding ctor, "Bad local variable type") rode through this suite green and only blew up
     * on a real install, at the exact call the catalog page makes. Initializing here runs the real
     * verifier over every body; a class whose static initialiser needs the network would equally
     * have failed on first use in the app, which is what this suite exists to catch.
     */
    private fun verifyAll(extension: LoadedApkExtension, report: StringBuilder) {
        val jar = (extension.classLoader as java.net.URLClassLoader).urLs.first().let { File(it.toURI()) }
        val problems = linkedMapOf<String, Int>()
        var total = 0
        java.util.jar.JarFile(jar).use { jf ->
            for (entry in jf.entries()) {
                if (!entry.name.endsWith(".class")) continue
                // Rhino's own debugger window (a copy rides along in some extensions): never loaded, and it
                // needs AWT, which the trimmed runtime leaves out.
                if (entry.name.startsWith("org/mozilla/javascript/tools/")) continue
                total++
                val name = entry.name.removeSuffix(".class").replace('/', '.')
                try {
                    Class.forName(name, true, extension.classLoader)
                } catch (error: Throwable) {
                    // Rhino's Context mentions java.beans in two method signatures; listing methods resolves
                    // them, running a script does not, and Android has no java.beans either.
                    if (error is NoClassDefFoundError && error.message?.startsWith("java/beans/") == true) continue
                    problems.merge("${error.javaClass.simpleName}: ${error.message?.take(600)}", 1, Int::plus)
                }
            }
        }
        if (problems.isNotEmpty()) report.appendLine("VERIFY ${extension.extension.packageName}: ${problems.values.sum()} of $total classes: $problems")
    }

    @Test
    fun `every sample loads and creates its sources`() {
        if (apks.isEmpty()) { println("no sample APKs, skipping"); return }
        val data = Files.createTempDirectory("apk-host-samples").toFile()
        val host = ApkHost(data).also { it.awaitLoaded() }
        val report = StringBuilder()
        var loaded = 0
        val failures = mutableListOf<String>()
        val started = System.currentTimeMillis()
        for (apk in apks) {
            val outcome = runCatching {
                val copy = File(data, "incoming-${apk.name}")
                apk.copyTo(copy, overwrite = true)
                val installed = host.install(copy, null)
                val extension = host.registry.extensions().firstOrNull { it.extension.packageName == installed.packageName }
                    ?: error("not loaded: " + host.registry.failures().joinToString { it.message })
                // Settings and filters are what the page asks for first; both run extension code.
                extension.adapters.forEach { adapter ->
                    adapter.info(app.hibiki.apk.ApkPreferences.describe(host.application, adapter))
                    runBlocking { adapter.filterCatalog() }
                }
                extension.mangaAdapters.forEach { adapter ->
                    adapter.info(app.hibiki.apk.ApkPreferences.describe(host.application, adapter))
                    runBlocking { adapter.filterCatalog() }
                }
                verifyAll(extension, report)
                extension.adapters.size + extension.mangaAdapters.size
            }
            outcome.onSuccess { loaded++; report.appendLine("OK    ${apk.name}: $it source(s)") }
            outcome.onFailure {
                failures += apk.name
                var cause: Throwable = it
                while (cause.cause != null && cause.cause !== cause) cause = cause.cause!!
                report.appendLine("FAIL  ${apk.name}: ${it.message} <- ${cause.javaClass.simpleName}: ${cause.message} @ ${cause.stackTrace.take(4).joinToString(" | ")}")
            }
        }
        report.appendLine("loaded $loaded of ${apks.size} in ${(System.currentTimeMillis() - started) / 1000}s")
        File("build").mkdirs()
        File("build/samples-report.txt").writeText(report.toString())
        // A class the JVM's verifier rejects must fail this suite, not merely appear in the
        // report: a whole verify family once rode through green this way and only surfaced as
        // a live 'source fetches nothing' on a real install.
        assertTrue(report.lines().none { it.startsWith("VERIFY") }, "the verifier rejected classes: " + report.lines().filter { it.startsWith("VERIFY") }.joinToString("; ").take(400))
        println(report.lines().filter { it.startsWith("FAIL") || it.startsWith("loaded") }.joinToString("\n"))
        assertTrue(loaded > 0)
        data.deleteRecursively()
    }
}
