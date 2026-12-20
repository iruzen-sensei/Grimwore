package eu.kanade.tachiyomi.source.model

/**
 * The update strategy of a single [SManga], as extensions-lib 1.4 declares it. The anime tree's
 * [eu.kanade.tachiyomi.animesource.model.AnimeUpdateStrategy] is its own enum: an extension dex
 * references the class it was compiled against, so neither can alias the other.
 */
@Suppress("UNUSED")
enum class UpdateStrategy {
    ALWAYS_UPDATE,
    ONLY_FETCH_ONCE,
}
