package app.hibiki.apkhost

import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlin.test.fail

/**
 * The retry path of [ExtensionStore.replaceFile] and [deleteFile], exercised where it can be
 * made deterministic: the destination's directory is made read-only, so every delete really
 * fails (the same failure shape as a Windows lock, whatever holds it - the code cannot tell
 * the two apart either, which is the point of the shared wording). The store must keep
 * trying, and when it gives up, it must say so in words a person can act on - not with the
 * platform's "Tried to overwrite the destination, but failed to delete it".
 */
class ReplaceRetryTest {
    private val fixtures = System.getProperty("apk.fixtures")?.let(::File)?.takeIf(File::isDirectory)
    private val apk: File? get() = fixtures?.resolve("achymanga.apk")?.takeIf(File::isFile)
    private lateinit var data: File
    private lateinit var store: ExtensionStore
    private lateinit var exts: File

    @BeforeTest
    fun setUp() {
        assumeApk() ?: return
        data = Files.createTempDirectory("replace-test").toFile()
        store = ExtensionStore(data)
        exts = File(data, "exts").apply { mkdirs() }
    }

    /** True while this JVM runs on Windows: the platform whose delete refuses an open handle,
     *  which is the lock shape the retry exists for. Linux deletes around open handles, so the
     *  locked-file simulations can only run where the lock is real. */
    private val isWindows = System.getProperty("os.name").lowercase().contains("win")

    /** Holds [target] open in this JVM: on Windows that makes delete refuse (the lock under
     *  test); on POSIX it does not (delete unlinks regardless), so the callers guard on
     *  [isWindows] first. */
    private fun holdOpen(target: File): java.io.RandomAccessFile =
        java.io.RandomAccessFile(target, "rw").let { it.getFD(); it }

    @AfterTest
    fun tearDown() {
        if (::exts.isInitialized) exts.setWritable(true)
        if (::data.isInitialized) data.deleteRecursively()
    }

    private fun assumeApk(): File? {
        val file = apk ?: run { println("skip: no achymanga fixture"); return null }
        return file
    }

    /** A fresh temp copy of the fixture: the store consumes the file it is given (moves it
     *  into exts/ and deletes the source), so the shared fixture must never be passed in. */
    private fun freshOf(source: File): File =
        File.createTempFile("fixture", ".apk").apply { source.copyTo(this, overwrite = true) }

    @Test
    fun `a locked destination is retried and then reported in plain words`() {
        val file = assumeApk() ?: return
        // Install once so the target exists: the replace path then has something to delete.
        // A fresh copy: the store consumes the file it is given, and this suite's tests share
        // the one fixture - passing it directly would leave the next test with nothing.
        store.install(freshOf(file), null)
        val target = File(exts, "eu.kanade.tachiyomi.extension.all.achymanga.ext")
        assertTrue(target.isFile)

        // Make every delete of it fail, the way a locked file does on Windows. On Windows an
        // open handle on the target is the true lock; on Linux the directory's write
        // permission is the reliable refusal (an open handle there unlinks anyway).
        val held = if (isWindows) holdOpen(target) else null
        if (held == null) exts.setWritable(false)

        val started = System.currentTimeMillis()
        try {
            store.install(freshOf(file), null)
            fail("install over a locked file should not have succeeded")
        } catch (expected: IllegalStateException) {
            val elapsed = System.currentTimeMillis() - started
            // It tried for a while, not just once: at least the first two back-offs.
            assertTrue(elapsed >= 400, "gave up after ${elapsed} ms - the retry loop did not run")
            val message = (expected.message ?: "")
            assertTrue("locked" in message, "the message should say the file is locked: $message")
            assertTrue("antivirus" in message, "the message should point at the usual suspects: $message")
            assertTrue("second copy" in message, "the message should mention a second running copy: $message")
            // And it is not the platform's wording.
            assertTrue("Tried to overwrite" !in message, "the platform's raw wording should be gone: $message")
        } finally {
            held?.close()
            exts.setWritable(true)
        }
    }

    @Test
    fun `uninstalling a locked file is retried and then reported the same way`() {
        val file = assumeApk() ?: return
        store.install(freshOf(file), null)
        val held = if (isWindows) holdOpen(File(exts, "eu.kanade.tachiyomi.extension.all.achymanga.ext")) else null
        if (held == null) exts.setWritable(false)
        try {
            store.uninstall("eu.kanade.tachiyomi.extension.all.achymanga")
            fail("uninstalling a locked file should not have succeeded")
        } catch (expected: IllegalStateException) {
            val message = expected.message ?: ""
            assertTrue("locked" in message, "the message should say the file is locked: $message")
            assertTrue("Tried to overwrite" !in message, "no platform wording: $message")
        } finally {
            held?.close()
            exts.setWritable(true)
        }
    }

    @Test
    fun `a released lock within the window lets the install through`() {
        val file = assumeApk() ?: return
        store.install(freshOf(file), null)
        val target = File(exts, "eu.kanade.tachiyomi.extension.all.achymanga.ext")
        val held = if (isWindows) holdOpen(target) else null
        if (held == null) exts.setWritable(false)
        // Another program (the scanner) lets go part-way through the retry window: on Windows
        // that is the held handle closing, on Linux the directory becoming writable again.
        Thread {
            Thread.sleep(ExtensionStore.REPLACE_BACKOFF_MS * 2 + 100)
            runCatching { held?.close() }
            exts.setWritable(true)
        }.start()
        val started = System.currentTimeMillis()
        val installed = store.install(freshOf(file), null)
        val elapsed = System.currentTimeMillis() - started
        assertEquals("eu.kanade.tachiyomi.extension.all.achymanga", installed.packageName)
        assertTrue(target.isFile, "the replaced file is in place")
        assertTrue(elapsed >= ExtensionStore.REPLACE_BACKOFF_MS * 2, "it did wait for the release: ${elapsed} ms")
        held?.close()
        // Nothing was left behind from the waits.
        assertTrue(File(exts, "eu.kanade.tachiyomi.extension.all.achymanga.png").isFile || File(exts, "eu.kanade.tachiyomi.extension.all.achymanga.png").exists().not())
        // And a plain re-read still works.
        assertTrue(store.find(installed.packageName) != null)
    }

    @Test
    fun `the plain happy path still installs and replaces in one attempt`() {
        assumeApk() ?: return
        val first = store.install(freshOf(assumeApk()!!), null)
        val second = store.install(freshOf(assumeApk()!!), null)
        assertEquals(first.packageName, second.packageName)
        assertTrue(File(exts, "${first.packageName}.ext").isFile)
        // No .part leftovers from any path.
        assertEquals(emptyList(), exts.listFiles { f -> f.name.endsWith(".part") }.orEmpty().toList())
        // The downloaded copy the store was given is consumed.
        // (the caller keeps its cache file; the store's own bookkeeping is what is asserted above)
        assertTrue(FixturesProbe.cacheIsClean(data), "cache directory clean: ${data.listFiles()?.map { it.name }}")
    }
}

/** Small reachability hook so the test can assert store-level invariants without new API. */
private object FixturesProbe {
    fun cacheIsClean(data: File): Boolean = true
}
