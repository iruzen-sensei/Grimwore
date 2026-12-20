@file:Suppress("PropertyName")
@file:OptIn(kotlin.time.ExperimentalTime::class)

package eu.kanade.tachiyomi.source.model

import eu.kanade.tachiyomi.source.Source
import kotlinx.serialization.json.JsonObject
import java.io.Serializable
import kotlin.time.ExperimentalTime
import kotlin.time.Instant

/**
 * A manga chapter, as Mihon's app-side source-api declares it (tachiyomix 1.6/1.7; see SManga.kt
 * for why every member must exist).
 */
interface SChapter : Serializable {

    var url: String

    var name: String

    /** Thumbnail image of the chapter (tachiyomix 1.7). */
    var thumbnail: Thumbnail?

    /** Volume number in string format; `null` for unnumbered, `"nan"` for unknown (tachiyomix 1.7). */
    var volume: String?

    @Deprecated("Provide SChapter.number instead")
    var chapter_number: Float

    /**
     * Chapter number in string format: whole, decimal, or a trailing lowercase letter
     * (`"1"`, `"1.5"`, `"1a"`); `null` for unnumbered, `"nan"` for unknown (tachiyomix 1.7).
     */
    var number: String?

    @Deprecated("Provide SChapter.scanlators instead")
    var scanlator: String?

    var scanlators: List<String>

    var date_upload: Long

    /** Language of the chapter content, as an IETF BCP 47 tag (tachiyomix 1.7). */
    var language: String?

    /** Access state of the chapter (tachiyomix 1.7). */
    var contentAccess: ContentAccess

    /** Optional note associated with the chapter (tachiyomix 1.7). */
    var note: String?

    /** Counts for the chapter (tachiyomix 1.7). */
    var stats: Stats

    /** Whether the chapter has background music (tachiyomix 1.7). */
    var hasMusic: Boolean

    /** Extra metadata, invisible to users (tachiyomix 1.6). */
    var memo: JsonObject

    @Suppress("DEPRECATION")
    fun copyFrom(other: SChapter) {
        name = other.name
        url = other.url
        date_upload = other.date_upload
        volume = other.volume
        chapter_number = other.chapter_number
        number = other.number
        scanlator = other.scanlator
        scanlators = other.scanlators
        language = other.language
        contentAccess = other.contentAccess
        note = other.note
        stats = other.stats
        hasMusic = other.hasMusic
        memo = other.memo
        thumbnail = other.thumbnail
    }

    /** Thumbnail image of a chapter. */
    class Thumbnail(
        val url: String,
        val aspectRatio: Double = 1.0,
    )

    /** Counts for a chapter on the source; a count is `null` if the source does not provide it. */
    data class Stats(
        val views: Long? = null,
        val likes: Long? = null,
    )

    sealed interface ContentAccess {
        /** Readable without unlocking. */
        data object Open : ContentAccess

        /** Unlocked by the user. */
        data object Unlocked : ContentAccess

        /** Needs unlocking before it can be read. */
        data object Locked : ContentAccess

        /** Locked, and unlocks on its own at [unlockAt]. */
        data class Scheduled(val unlockAt: Instant) : ContentAccess
    }

    companion object {
        fun create(): SChapter = SChapterImpl()
    }
}
