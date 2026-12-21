package app.hibiki.apkhost

import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull

/**
 * Which of the two file readers the store uses keeps its handle open after the call returns:
 * apk-parser's ApkFile (closed by `use` in readManifest) and apksig's ApkVerifier (used by
 * signingFingerprint, called on every installed `.ext` by every list()). On Windows a handle
 * left open is what makes the file undeletable, and every later reinstall of that extension
 * dies with "Tried to overwrite the destination, but failed to delete it". Linux does not
 * lock that way, but a descriptor still open here is the same leak there.
 */
class ReaderHandleTest {
    private val fixtures = System.getProperty("apk.fixtures")?.let(::File)?.takeIf(File::isDirectory)
    private fun fixture(name: String): File? = fixtures?.resolve(name)?.takeIf(File::isFile)

    private val fdList: Array<String>? get() = File("/proc/self/fd").list()

    private fun fdsPointingAt(file: File): List<String> =
        fdList?.mapNotNull { fd ->
            runCatching { File("/proc/self/fd/$fd").canonicalPath }.getOrNull()
        }?.filter { it == file.canonicalPath } ?: emptyList()

    @Test
    fun `apk-parser does not leave the file open after readManifest`() {
        val apk = fixture("missav.apk") ?: return println("skip: no missav fixture")
        // The fd half can only run where /proc/self/fd exists (POSIX); on Windows there is no
        // open-handle list to read, so the whole suite's subject is unobservable there.
        if (fdList == null) return println("skip: no /proc/self/fd on this platform")
        ExtensionStore.readManifest(apk)
        System.gc(); Thread.sleep(50)
        assertEquals(emptyList(), fdsPointingAt(apk), "ApkFile left the APK open after readManifest")
    }

    @Test
    fun `apksig does not leave the file open after signingFingerprint`() {
        val apk = fixture("missav.apk") ?: return println("skip: no missav fixture")
        if (fdList == null) return println("skip: no /proc/self/fd on this platform")
        val fingerprint = ExtensionStore.signingFingerprint(apk)
        assertNotNull(fingerprint, "the fixture should be a signed APK")
        System.gc(); Thread.sleep(50)
        assertEquals(emptyList(), fdsPointingAt(apk), "ApkVerifier left the APK open after signingFingerprint")
    }

    @Test
    fun `repeated verify-then-GC never accumulates handles`() {
        val apk = fixture("missav.apk") ?: return println("skip: no missav fixture")
        val before = fdList?.size ?: return println("skip: no /proc/self/fd on this platform")
        repeat(20) {
            ExtensionStore.signingFingerprint(apk)
            ExtensionStore.readManifest(apk)
        }
        System.gc(); Thread.sleep(50)
        val after = fdList?.size ?: return
        assertEquals(0, after - before, "20 verify+manifest rounds grew the descriptor count")
    }
}
