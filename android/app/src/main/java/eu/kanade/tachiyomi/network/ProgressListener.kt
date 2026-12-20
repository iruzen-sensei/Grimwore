package eu.kanade.tachiyomi.network

/** A listener of download progress, as Mihon's source-api declares it (used by Page). */
interface ProgressListener {
    fun update(bytesRead: Long, contentLength: Long, done: Boolean)
}
