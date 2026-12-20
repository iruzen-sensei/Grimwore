@file:Suppress("PropertyName")

package eu.kanade.tachiyomi.source.model

import eu.kanade.tachiyomi.source.Source
import kotlinx.serialization.json.JsonObject
import java.io.Serializable

/**
 * A manga, as Mihon's app-side source-api declares it (tachiyomix 1.6/1.7 - what the extensions
 * in the wild link against; the nested classes older builds reference must all exist or the dex
 * fails to load). Beside Aniyomi's anime tree in this app; the adapter serializes a subset.
 */
interface SManga : Serializable {

    var url: String

    var title: String

    /** Alternative titles for the manga (tachiyomix 1.7). */
    var altTitles: List<String>

    var thumbnail_url: String?

    /** URL of the manga's banner image (tachiyomix 1.7). */
    var banner: String?

    var artist: String?

    var author: String?

    var status: Int

    /** Primary language of the manga, as an IETF BCP 47 tag (tachiyomix 1.7). */
    var language: String?

    /** Language the manga was originally published in (tachiyomix 1.7). */
    var originalLanguage: String?

    /** Age-based content rating of the manga (tachiyomix 1.7). */
    var contentRating: ContentRating?

    /** Source-provided rating of the manga (tachiyomix 1.7). */
    var rating: Rating?

    var description: String?

    @Deprecated("Provide SManga.genres instead")
    var genre: String?

    var genres: List<String>

    /** Links to other sites about the manga (tachiyomix 1.7). */
    var externalLinks: List<ExternalLink>

    /** Labelled information about the manga that has no property of its own (tachiyomix 1.7). */
    var extraInfo: List<ExtraInfo>

    /** Ids of the manga on trackers, keyed by tracker (tachiyomix 1.7). */
    var trackers: Map<Tracker, String>

    /** Counts for the whole manga (tachiyomix 1.7). */
    var stats: Stats

    /** Preferred reading mode provided by the source (tachiyomix 1.7). */
    var readingMode: ReadingMode?

    var update_strategy: UpdateStrategy

    var initialized: Boolean

    /** Extra metadata, invisible to users (tachiyomix 1.6). */
    var memo: JsonObject

    fun copy() = create().also {
        it.url = url
        it.title = title
        it.altTitles = altTitles
        it.artist = artist
        it.author = author
        it.description = description
        it.genres = genres
        it.status = status
        it.thumbnail_url = thumbnail_url
        it.banner = banner
        it.language = language
        it.originalLanguage = originalLanguage
        it.contentRating = contentRating
        it.rating = rating
        it.externalLinks = externalLinks
        it.extraInfo = extraInfo
        it.trackers = trackers
        it.stats = stats
        it.readingMode = readingMode
        it.update_strategy = update_strategy
        it.initialized = initialized
        it.memo = memo
    }

    /** Rating of a manga on the source. */
    class Rating(
        val score: Int,
        val votes: Int? = null,
    )

    /** Link to another site about a manga. */
    class ExternalLink(
        val label: String,
        val url: String,
        val language: String? = null,
    )

    /** Entry of [SManga.extraInfo]. */
    class ExtraInfo(
        val label: String,
        val value: String,
    )

    /** Trackers a source can give the manga's id for in [SManga.trackers]. */
    enum class Tracker {
        AniList,
        Bangumi,
        Comick,
        Hikka,
        Kitsu,
        MangaBaka,
        MangaUpdates,
        MyAnimeList,
        Shikimori,
        AnimePlanet,
        NovelUpdates,
    }

    /** Counts for a manga on the source; a count is `null` if the source does not provide it. */
    data class Stats(
        val views: Long? = null,
        val likes: Long? = null,
        val followers: Long? = null,
    )

    enum class ContentRating {
        Everyone,
        Teen,
        Mature,
        Adults,
    }

    enum class ReadingMode {
        /** Pages read from right to left, as in most manga. */
        RightToLeft,

        /** Pages read from left to right, as in most comics. */
        LeftToRight,

        /** One continuous vertical strip, as in most webtoons. */
        LongStrip,
    }

    companion object {
        const val UNKNOWN = 0
        const val ONGOING = 1
        const val COMPLETED = 2
        const val LICENSED = 3
        const val PUBLISHING_FINISHED = 4

        /** The manga's publication stopped before its planned end. */
        const val CANCELLED = 5
        const val ON_HIATUS = 6

        /** The source stopped releasing the manga, while its publication goes on. */
        const val DROPPED = 7

        /** The manga is announced but hasn't started publishing. */
        const val UPCOMING = 8

        fun create(): SManga = SMangaImpl()
    }
}
