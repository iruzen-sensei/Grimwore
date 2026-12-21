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

    /** How many file descriptors this JVM has open right now. */
    private fun openFdCount(): Int = File("/proc/self/fd").list()!!.size

    /** The paths of the descriptors pointing into the host's data directory. */
    private fun openFdsIn(dir: File): List<String> =
        File("/proc/self/fd").list()!!.mapNotNull { fd ->
            runCatching { File("/proc/self/fd/$fd").canonicalPath }.getOrNull()
        }.filter { it.startsWith(dir.canonicalPath) }

    @Test
    fun `listing installed extensions does not grow the open handles`() {
        val apk = fixture("missav.apk") ?: return println("skip: no missav fixture")
        val data = Files.createTempDirectory("leak-test").toFile()
        val host = ApkHost(data)
        try {
            host.install(apk, null)
            // The steady state the app lives in: describe() is what the renderer's sources query
            // polls. If a describe() leaks one handle per call, an hour of polling owns every
            // extension's file - and on Windows, every later reinstall dies on the lock.
            repeat(5) { host.describe() }
            val before = openFdCount()
            val beforeInData = openFdsIn(data)
            repeat(10) { host.describe() }
            val leaked = openFdCount() - before
            val leakedInData = openFdsIn(data) - beforeInData
            assertEquals(0, leaked, "10 describe() calls leaked $leaked descriptors; in-data: $leakedInData")
        } finally {
            data.deleteRecursively()
        }
    }

    @Test
    fun `reinstalling an installed extension replaces its file`() {
        val apk = fixture("missav.apk") ?: return println("skip: no missav fixture")
        val data = Files.createTempDirectory("reinstall-test").toFile()
        val host = ApkHost(data)
        try {
            val first = host.install(apk, null)
            // Simulate the app's polling between installs, then install the same version again:
            // the path that failed with "Tried to overwrite the destination" for real users.
            repeat(3) { host.describe() }
            val second = host.install(apk, null)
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
        val apk = fixture("achymanga.apk") ?: return println("skip: no achymanga fixture")
        val data = Files.createTempDirectory("uninstall-test").toFile()
        val host = ApkHost(data)
        try {
            host.install(apk, null)
            host.uninstall("eu.kanade.tachiyomi.extension.all.achymanga")
            assertTrue(host.store.find("eu.kanade.tachiyomi.extension.all.achymanga") == null)
            val again = host.install(apk, null)
            assertTrue(host.store.find(again.packageName) != null)
        } finally {
            data.deleteRecursively()
        }
    }
}
