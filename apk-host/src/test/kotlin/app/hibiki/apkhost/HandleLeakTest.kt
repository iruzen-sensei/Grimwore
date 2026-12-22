package app.hibiki.apkhost

import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * Windows reinstalls, tested where the handle leaks would leave them broken: replacing an
 * installed `.ext` fails on Windows for as long as anything still holds the file open, so this
 * suite walks the real paths (install, list, reinstall) while watching the open file
 * descriptors on this JVM. Linux does not lock files the way Windows does, but a handle our
 * code leaves open here is the same leak that makes the file undeletable there - and the
 * reinstall at the end is exactly the step that threw "Tried to overwrite the destination, but
 * failed to delete it" for real users.
 *
 * The APK fixtures are the real ones (MissAV from the anime index, AchyManga from the manga
 * one); without the system property the suite skips, which is what happens on a machine
 * without them.
 */
class HandleLeakTest {
    private val fixtures = System.getProperty("apk.fixtures")?.let(::File)?.takeIf(File::isDirectory)
    private fun fixture(name: String): File? = fixtures?.resolve(name)?.takeIf(File::isFile)

    /** A fresh copy of a fixture: the store consumes the file it is given (moves it into place
     *  and deletes it), so a shared fixture would be eaten by the first install and gone for
     *  the second test. Each call gets its own copy, the way a real download always would. */
    private fun freshCopyOf(name: String): File? {
        val source = fixture(name) ?: return null
        return File.createTempFile("fixture", ".apk").apply { source.copyTo(this, overwrite = true) }
    }

    /** How many file descriptors this JVM has open right now; null where /proc does not exist
     *  (Windows), where the suite's fd-counting half cannot run and says so by skipping. */
    private fun fdList(): Array<String>? = File("/proc/self/fd").list()

    private fun openFdCount(): Int? = fdList()?.size

    /** The paths of the descriptors pointing into the host's data directory. */
    private fun openFdsIn(dir: File): List<String> =
        fdList()?.mapNotNull { fd ->
            runCatching { File("/proc/self/fd/$fd").canonicalPath }.getOrNull()
        }?.filter { it.startsWith(dir.canonicalPath) } ?: emptyList()

    @Test
    fun `listing installed extensions does not grow the open handles`() {
        // Same reasoning as the reinstall test: the handles are the subject, the extension
        // only has to load.
        val data = Files.createTempDirectory("leak-test").toFile()
        val host = ApkHost(data).also { it.awaitLoaded() }
        try {
            host.install(freshCopyOf("achymanga.apk") ?: return println("skip: no fixture"), null)
            // The steady state the app lives in: describe() is what the renderer's sources query
            // polls. If a describe() leaks one handle per call, an hour of polling owns every
            // extension's file - and on Windows, every later reinstall dies on the lock.
            repeat(5) { host.describe() }
            val before = openFdCount() ?: return println("skip: no /proc/self/fd on this platform")
            val beforeInData = openFdsIn(data)
            repeat(10) { host.describe() }
            val leaked = (openFdCount() ?: return) - before
            val leakedInData = openFdsIn(data) - beforeInData
            assertEquals(0, leaked, "10 describe() calls leaked $leaked descriptors; in-data: $leakedInData")
        } finally {
            data.deleteRecursively()
        }
    }

    @Test
    fun `reinstalling an installed extension replaces its file`() {
        // The subject is the file handling, not this one extension: AchyManga loads on every
        // platform the suite runs on (MissAV's dex trips a JVM-verification corner on Windows).
        val data = Files.createTempDirectory("reinstall-test").toFile()
        val host = ApkHost(data).also { it.awaitLoaded() }
        try {
            val first = host.install(freshCopyOf("achymanga.apk") ?: return println("skip: no fixture"), null)
            // Simulate the app's polling between installs, then install the same version again:
            // the path that failed with "Tried to overwrite the destination" for real users.
            repeat(3) { host.describe() }
            val second = host.install(freshCopyOf("achymanga.apk") ?: return println("skip: no fixture"), null)
            assertEquals(first.packageName, second.packageName)
            assertTrue(File(data, "exts/${second.packageName}.ext").isFile, "the replaced file is in place")
            // And the store still reads it back.
            assertTrue(host.store.find(second.packageName) != null)
        } finally {
            data.deleteRecursively()
        }
    }

    @Test
    fun `uninstalling then installing works without a restart`() {
        val data = Files.createTempDirectory("uninstall-test").toFile()
        val host = ApkHost(data).also { it.awaitLoaded() }
        try {
            host.install(freshCopyOf("achymanga.apk") ?: return println("skip: no fixture"), null)
            host.uninstall("eu.kanade.tachiyomi.extension.all.achymanga")
            assertTrue(host.store.find("eu.kanade.tachiyomi.extension.all.achymanga") == null)
            val again = host.install(freshCopyOf("achymanga.apk") ?: return println("skip: no fixture"), null)
            assertTrue(host.store.find(again.packageName) != null)
        } finally {
            data.deleteRecursively()
        }
    }
}
