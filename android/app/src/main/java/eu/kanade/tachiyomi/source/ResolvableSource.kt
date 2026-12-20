package eu.kanade.tachiyomi.source

import eu.kanade.tachiyomi.source.model.SChapter
import eu.kanade.tachiyomi.source.model.SManga

/** A manga source that can resolve a URL into a manga resource (tachiyomix 1.7). */
interface ResolvableSource {

    /** Checks whether the given [url] can be resolved by this source. */
    fun isResolvable(url: String): Boolean

    /** Resolves the given [url] into a [Resource]. */
    suspend fun resolve(url: String): Resource

    sealed interface Resource {

        /** A manga resource, optionally containing a specific chapter. */
        class Manga(
            val manga: SManga,
            val chapter: SChapter? = null,
        ) : Resource
    }
}
