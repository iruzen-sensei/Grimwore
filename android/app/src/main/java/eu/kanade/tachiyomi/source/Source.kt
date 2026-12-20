package eu.kanade.tachiyomi.source

import eu.kanade.tachiyomi.source.model.FilterList
import eu.kanade.tachiyomi.source.model.MangasPage
import eu.kanade.tachiyomi.source.model.Page
import eu.kanade.tachiyomi.source.model.SChapter
import eu.kanade.tachiyomi.source.model.SManga
import eu.kanade.tachiyomi.source.model.SMangaUpdate
import rx.Observable

/**
 * The base manga source contract, as Mihon's app-side source-api declares it (tachiyomix
 * 1.6/1.7 - what the extensions in the wild link against). The anime tree's AnimeSource is its
 * twin; this app's ApkMangaSourceAdapter drives it.
 */
interface Source {

    /** ID for the source. Must be unique. */
    val id: Long

    /** Name of the source. */
    val name: String

    @Deprecated("Use the language API instead", ReplaceWith("language"))
    val lang: String
        get() = ""

    /**
     * Primary language of the source, as an IETF BCP 47 tag; legacy "all"/"other" normalize to
     * "mul"/"und" (tachiyomix 1.7).
     */
    @Suppress("DEPRECATION")
    val language: String
        get() = when (lang) {
            "all" -> "mul"
            "", "other" -> "und"
            else -> lang
        }

    /** Whether the source has support for latest updates. */
    val supportsLatest: Boolean

    /** The list of filters for the source. */
    fun getFilterList(): FilterList = FilterList()

    /** A page of the source's popular manga (tachiyomix 1.6). */
    suspend fun getPopularManga(page: Int): MangasPage

    /** A page of the source's latest updates (tachiyomix 1.6). */
    suspend fun getLatestUpdates(page: Int): MangasPage

    /** A page of search results (tachiyomix 1.6). */
    suspend fun getSearchManga(page: Int, query: String, filters: FilterList): MangasPage

    /**
     * Updated information for a manga (tachiyomix 1.6): details and/or chapters in one call.
     * If a value is not requested, the existing provided value can be returned as-is.
     */
    suspend fun getMangaUpdate(
        manga: SManga,
        chapters: List<SChapter>,
        fetchDetails: Boolean,
        fetchChapters: Boolean,
    ): SMangaUpdate

    /** The pages a chapter has, in reading order - the index is ignored (tachiyomix 1.6). */
    suspend fun getPageList(chapter: SChapter): List<Page>

    @Deprecated("Use the combined suspend API instead", ReplaceWith("getMangaUpdate"))
    fun fetchMangaDetails(manga: SManga): Observable<SManga> = throw UnsupportedOperationException()

    @Deprecated("Use the combined suspend API instead", ReplaceWith("getMangaUpdate"))
    fun fetchChapterList(manga: SManga): Observable<List<SChapter>> = throw UnsupportedOperationException()

    @Deprecated("Use the suspend API instead", ReplaceWith("getPageList"))
    fun fetchPageList(chapter: SChapter): Observable<List<Page>> = throw UnsupportedOperationException()
}
