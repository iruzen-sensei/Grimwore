package app.hibiki.apkhost

import app.hibiki.apk.InstalledApkExtension
import com.android.apksig.ApkVerifier
import net.dongliu.apk.parser.ApkFile
import org.json.JSONObject
import org.w3c.dom.Element
import org.w3c.dom.Node
import java.io.File
import java.io.ByteArrayInputStream
import java.io.IOException
import java.security.MessageDigest
import javax.xml.parsers.DocumentBuilderFactory

/** What an APK declares about itself, before it is installed or trusted. */
class ApkManifest(
    val packageName: String,
    val label: String?,
    val versionName: String?,
    val versionCode: Long,
    val kind: app.hibiki.apk.ApkExtensionKind?,
    val sourceClassName: String?,
    val isNsfw: Boolean,
    val iconPng: ByteArray?,
)

/**
 * APK sources installed into the app: the APK files under <data>/exts, each with its icon, and the
 * signing certificates the person has agreed to trust (<data>/trust.json). Nothing here touches
 * the operating system's own installed software; loading is the registry's job.
 */
class ExtensionStore(private val root: File) {
    private val directory = File(root, DIRECTORY).apply { mkdirs() }
    private val trustFile = File(root, "trust.json")
    private val lock = Any()

    fun list(): List<InstalledApkExtension> =
        directory.listFiles().orEmpty()
            .filter { it.isFile && it.extension == EXTENSION }
            .mapNotNull { read(it) }
            .sortedBy { it.name.lowercase() }

    fun find(packageName: String): InstalledApkExtension? = list().firstOrNull { it.packageName == packageName }

    /** What an APK file declares, or null for a file that is not an anime extension. */
    fun inspect(apk: File): InstalledApkExtension? = read(apk)

    private fun read(apk: File): InstalledApkExtension? {
        val manifest = runCatching { readManifest(apk) }.getOrNull() ?: return null
        if (manifest.kind == null) return null
        val versionName = manifest.versionName ?: return null
        val fingerprint = signingFingerprint(apk)
        return InstalledApkExtension(
            packageName = manifest.packageName,
            name = (manifest.label ?: manifest.packageName).removePrefix("Aniyomi: ").removePrefix("Tachiyomi: "),
            versionName = versionName,
            versionCode = manifest.versionCode,
            kind = manifest.kind ?: return null,
            apiVersion = versionName.substringBefore('.').toIntOrNull(),
            sourceClassName = manifest.sourceClassName,
            isNsfw = manifest.isNsfw,
            signingFingerprint = fingerprint,
            isTrusted = fingerprint != null && trustedFingerprint(manifest.packageName) == fingerprint,
            file = apk,
            iconFile = File(directory, "${manifest.packageName}.png").takeIf(File::isFile),
        )
    }

    /**
     * Takes a downloaded APK in: checks it is an anime extension of a supported API, then moves it
     * into place and saves its icon. [expectedPackage], when given, must match (a repository entry
     * names the package it is supposed to be).
     */
    fun install(downloaded: File, expectedPackage: String? = null): InstalledApkExtension {
        val inspected = read(downloaded) ?: error("The file is not an Aniyomi anime or Mihon manga extension")
        require(inspected.packageName.matches(PACKAGE_NAME_PATTERN)) { "Invalid package name: ${inspected.packageName}" }
        if (expectedPackage != null) {
            require(inspected.packageName == expectedPackage) { "Package mismatch: expected $expectedPackage, got ${inspected.packageName}" }
        }
        requireNotNull(inspected.sourceClassName) { "The extension does not declare a source class" }
        val supportedVersions = if (inspected.kind == app.hibiki.apk.ApkExtensionKind.ANIME) SUPPORTED_API_VERSIONS else SUPPORTED_MANGA_API_VERSIONS
        val api = inspected.apiVersion
        require(api != null && api in supportedVersions) {
            "This extension uses ${if (inspected.kind == app.hibiki.apk.ApkExtensionKind.ANIME) "Aniyomi" else "Mihon"} API ${api ?: "unknown"}; supported are ${supportedVersions.first}-${supportedVersions.last}"
        }
        requireNotNull(inspected.signingFingerprint) { "The extension is not signed" }

        val target = File(directory, "${inspected.packageName}.$EXTENSION")
        val icon = runCatching { readManifest(downloaded).iconPng }.getOrNull()
        synchronized(lock) {
            replaceFile(downloaded, target)
            downloaded.delete()
            File(directory, "${inspected.packageName}.png").let { file -> if (icon != null) file.writeBytes(icon) else file.delete() }
        }
        return read(target) ?: error("The installed extension could not be read back")
    }

    fun uninstall(packageName: String) {
        require(packageName.matches(PACKAGE_NAME_PATTERN)) { "Invalid package name: $packageName" }
        synchronized(lock) {
            deleteFile(File(directory, "$packageName.$EXTENSION"))
            deleteFile(File(directory, "$packageName.png"))
        }
    }

    /**
     * Moves [source] onto [target], which already exists. Windows will not delete a file that
     * anything still holds open - most often a virus scanner that has just noticed the new
     * file, occasionally another instance of the app - and a single immediate attempt fails
     * right there ("Tried to overwrite the destination, but failed to delete it"). So this
     * retries for a while (the scanner usually lets go within a second or two), asks the JVM to
     * release its own handles in between, and only then reports - in words that say what to do
     * about it, not in the platform's.
     */
    private fun replaceFile(source: File, target: File) {
        var lastError: Throwable? = null
        for (attempt in 1..REPLACE_ATTEMPTS) {
            try {
                if (target.exists() && !target.delete()) {
                    // copyTo(overwrite = true) would go through exactly this delete; going
                    // straight at it keeps the retry loop honest about what is failing.
                    throw IOException("delete did not remove $target")
                }
                source.copyTo(target, overwrite = false)
                return
            } catch (error: IOException) {
                lastError = error
                // Our own readers (apksig, apk-parser) are `use`-closed; anything the JVM still
                // holds is garbage that has not been collected yet. One nudge per retry.
                System.gc()
                Thread.sleep(REPLACE_BACKOFF_MS * attempt)
            }
        }
        throw IllegalStateException(
            "Could not replace ${target.name}: the file is locked by another program for the whole retry window " +
                "(${REPLACE_ATTEMPTS} attempts over ${(1..REPLACE_ATTEMPTS).sum() * REPLACE_BACKOFF_MS} ms). " +
                "Most often this is the antivirus scanning the freshly written file, or a second copy of the app " +
                "still running - close the other copy or pause the scanner, then try again.",
            lastError,
        )
    }

    /** Deletes a file, with the same patience as [replaceFile] and the same honest failure. */
    private fun deleteFile(file: File) {
        var lastError: Throwable? = null
        for (attempt in 1..REPLACE_ATTEMPTS) {
            if (!file.exists() || file.delete()) return
            try {
                if (!file.delete()) throw IOException("delete did not remove $file")
            } catch (error: IOException) {
                lastError = error
            }
            System.gc()
            Thread.sleep(REPLACE_BACKOFF_MS * attempt)
        }
        throw IllegalStateException(
            "Could not delete ${file.name}: the file is locked by another program. Most often this is the " +
                "antivirus, or a second copy of the app still running - close the other copy, then try again.",
            lastError,
        )
    }

    // --- trust ----------------------------------------------------------------------------------------

    private fun readTrust(): JSONObject = runCatching { JSONObject(trustFile.readText()) }.getOrDefault(JSONObject())

    fun trustedFingerprint(packageName: String): String? = synchronized(lock) { readTrust().optString(packageName, "").ifEmpty { null } }

    fun isTrusted(packageName: String, fingerprint: String): Boolean = trustedFingerprint(packageName) == fingerprint

    fun trust(packageName: String, fingerprint: String) = synchronized(lock) {
        trustFile.writeText(readTrust().put(packageName, fingerprint).toString())
    }

    fun forget(packageName: String) = synchronized(lock) {
        trustFile.writeText(readTrust().apply { remove(packageName) }.toString())
    }

    companion object {
        private const val DIRECTORY = "exts"
        private const val EXTENSION = "ext"
        private const val ANIME_EXTENSION_FEATURE = "tachiyomi.animeextension"
        private const val METADATA_SOURCE_CLASS = "tachiyomi.animeextension.class"
        private const val METADATA_NSFW = "tachiyomi.animeextension.nsfw"
        private const val MANGA_EXTENSION_FEATURE = "tachiyomi.extension"
        private const val MANGA_METADATA_SOURCE_CLASS = "tachiyomi.extension.class"
        private const val MANGA_METADATA_NSFW = "tachiyomi.extension.nsfw"
        private val PACKAGE_NAME_PATTERN = Regex("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+")
        /** How often replacing/deleting an installed file retries while a scanner holds it. */
        const val REPLACE_ATTEMPTS = 6
        /** The first back-off between attempts, in ms; grows by one unit each attempt. Read by
         *  the retry tests to time a mid-window release, so it stays public. */
        const val REPLACE_BACKOFF_MS = 250L

        /** extensions-lib v14 through v17 (hosters, seasons and related titles arrived in 16; 17 adds JsonObject extras to Video and Hoster). */
        val SUPPORTED_API_VERSIONS = 14..17

        /** Mihon's manga extension API (tachiyomi.extension): 1.4/1.5 carried the Rx API, 1.6 the suspend one this host implements. */
        val SUPPORTED_MANGA_API_VERSIONS = 1..6

        fun readManifest(apk: File): ApkManifest = ApkFile(apk).use { parsed ->
            val meta = parsed.apkMeta
            val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder()
                .parse(ByteArrayInputStream(parsed.manifestXml.toByteArray()))
            val metadata = HashMap<String, String>()
            val children = doc.getElementsByTagName("application").item(0)?.childNodes
            if (children != null) {
                for (i in 0 until children.length) {
                    val node = children.item(i)
                    if (node.nodeType == Node.ELEMENT_NODE && node.nodeName == "meta-data") {
                        val element = node as Element
                        val name = element.getAttribute("android:name")
                        if (name.isNotEmpty()) metadata[name] = element.getAttribute("android:value")
                    }
                }
            }
            val icon = runCatching {
                parsed.allIcons
                    .filter { it.isFile && it.data != null && it.path?.lowercase()?.endsWith(".png") == true }
                    .maxByOrNull { it.data.size }?.data
            }.getOrNull()
            ApkManifest(
                packageName = meta.packageName,
                label = meta.label,
                versionName = meta.versionName,
                versionCode = meta.versionCode ?: 0,
                kind = when {
                    meta.usesFeatures.orEmpty().any { it.name == ANIME_EXTENSION_FEATURE } -> app.hibiki.apk.ApkExtensionKind.ANIME
                    meta.usesFeatures.orEmpty().any { it.name == MANGA_EXTENSION_FEATURE } -> app.hibiki.apk.ApkExtensionKind.MANGA
                    else -> null
                },
                sourceClassName = metadata[if (meta.usesFeatures.orEmpty().any { it.name == MANGA_EXTENSION_FEATURE }) MANGA_METADATA_SOURCE_CLASS else METADATA_SOURCE_CLASS]?.takeIf(String::isNotBlank),
                isNsfw = metadata[if (meta.usesFeatures.orEmpty().any { it.name == MANGA_EXTENSION_FEATURE }) MANGA_METADATA_NSFW else METADATA_NSFW]?.toIntOrNull() == 1,
                iconPng = icon,
            )
        }

        /**
         * SHA-256 of each signer certificate, sorted and joined: the same string the Android build
         * stores, so a trust decision means the same thing on both. Null when the signature does not verify.
         */
        fun signingFingerprint(apk: File): String? = runCatching {
            val result = ApkVerifier.Builder(apk).build().verify()
            if (!result.isVerified) return null
            result.signerCertificates
                .map { MessageDigest.getInstance("SHA-256").digest(it.encoded).joinToString("") { b -> "%02x".format(b) } }
                .sorted()
                .joinToString(",")
                .takeIf(String::isNotBlank)
        }.getOrNull()
    }
}
