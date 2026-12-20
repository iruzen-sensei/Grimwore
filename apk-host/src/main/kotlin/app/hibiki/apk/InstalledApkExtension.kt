package app.hibiki.apk

import java.io.File

/** Which media an extension serves: Aniyomi anime or Mihon manga. */
enum class ApkExtensionKind { ANIME, MANGA }

/** An APK source installed into the app (not as a system package), as read from its own manifest. */
data class InstalledApkExtension(
    val packageName: String,
    val name: String,
    val versionName: String,
    val versionCode: Long,
    /** Which media the extension serves: Aniyomi anime ("tachiyomi.animeextension") or Mihon manga ("tachiyomi.extension"). */
    val kind: ApkExtensionKind,
    /** The extension API major version: the first component of versionName (14 in 14.10, 1 in 1.6.28). */
    val apiVersion: Int?,
    /** The entry point the extension declares. */
    val sourceClassName: String?,
    val isNsfw: Boolean,
    val signingFingerprint: String?,
    val isTrusted: Boolean,
    val file: File,
    val iconFile: File?,
)
