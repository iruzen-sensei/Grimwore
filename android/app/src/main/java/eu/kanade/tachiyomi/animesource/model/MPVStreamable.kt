package eu.kanade.tachiyomi.animesource.model

import java.nio.ByteBuffer

/**
 * A stream mpv reads through the source, see
 * [eu.kanade.tachiyomi.animesource.online.AnimeHttpSource.createMPVStreamFactory].
 *
 * Verbatim from extensions-lib 18 (yuzono/anime-extensions) - the API the current anime
 * extension builds compile against. MissAV v16.35's newest build references it, and any
 * extension class implementing it fails to link (NoClassDefFoundError at verification) on
 * every platform whose source API predates it - this app's bundled tree included, which is
 * why it is here now. The upstream `@AnimiruOnly` marker annotation is left off: it is not
 * runtime-retained, so neither linking nor running ever resolves it.
 */
interface MPVStreamable {
    /** Fills [buffer] from its position: the bytes read, 0 at the end, negative on error. */
    fun read(buffer: ByteBuffer): Int

    /** The new position, or negative if the stream can't seek. */
    fun seek(position: Long): Long

    /** The size in bytes, or negative if unknown. */
    fun size(): Long

    /** Called from another thread to abort a blocking [read]. */
    fun cancel()

    fun close()
}
