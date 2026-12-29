package app.hibiki.apk

import eu.kanade.tachiyomi.source.CatalogueSource
import eu.kanade.tachiyomi.source.model.SChapter
import eu.kanade.tachiyomi.source.model.SManga
import eu.kanade.tachiyomi.source.online.HttpSource
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import android.util.Log
import java.util.concurrent.ConcurrentHashMap

/**
 * A manga source from an installed Mihon extension (feature "tachiyomi.extension"), answering in
 * the page's own JSON shapes the way ApkSourceAdapter does for anime: popular/latest/search over
 * an offset-paginated cache, details by id, the chapter list of a title, and the page list of a
 * chapter (its image urls resolved through ApkImageProxy, which applies the source's headers).
 * Every call is guarded the same way (extensions are third-party code) and runs off the caller's
 * thread with a deadline.
 */
class ApkMangaSourceAdapter(
    val extension: InstalledApkExtension,
    private val source: CatalogueSource,
) {
    /** "apkm:<Mihon source id>" - the "apk:" prefix stays anime's; a manga id can never collide with it. */
    val id: String = "apkm:${java.lang.Long.toUnsignedString(source.id)}"
    val name: String get() = source.name
    val lang: String get() = source.lang
    val supportsLatest: Boolean get() = source.supportsLatest
    val mihonSourceId: Long get() = source.id
    val catalogue: CatalogueSource get() = source
    val baseUrl: String? get() = runCatching { (source as? HttpSource)?.baseUrl }.getOrNull()?.takeIf(String::isNotBlank)

    private val pageCache = LinkedHashMap<String, CachedPages>(16, 0.75f, true)
    private val paginationMutex = Mutex()
    /** The cover a listing gave, by manga id: details often come back without one. */
    private val listedThumbnails = ConcurrentHashMap<String, String>()
    /** Number, name and date of each chapter listed so far: the page asks for pages by chapter id alone. */
    private val chapterMeta = ConcurrentHashMap<String, JSONObject>()

    fun info(settings: JSONArray = JSONArray()): JSONObject = JSONObject().apply {
        put("id", id)
        put("name", name)
        put("version", extension.versionName)
        put("lang", lang)
        put("isNsfw", extension.isNsfw)
        put("kind", "manga")
        put("capabilities", JSONArray().apply {
            put("MANGA")
            if (supportsLatest) put("LATEST_RELEASES")
        })
        put("settings", settings)
        put("website", baseUrl ?: JSONObject.NULL)
        put("packageName", extension.packageName)
    }

    /** SearchRequest -> title list. No query and no filters is the source's popular list; sort "latest" its latest updates. */
    suspend fun search(request: JSONObject): JSONArray {
        val limit = request.optInt("limit", 24).coerceIn(0, MAX_PAGE_SIZE)
        if (limit == 0) return JSONArray()
        val offset = request.optInt("offset", 0).coerceAtLeast(0)
        val query = request.optString("query", "").trim()
        val filters = request.optJSONObject("filters") ?: JSONObject()
        val latest = request.optString("sort", "") == SORT_LATEST && supportsLatest && query.isEmpty() && filters.length() == 0
        val key = (if (latest) "latest" else "q:$query") + "|" + ApkFilters.cacheKey(filters)
        return guarded("search") {
            paginationMutex.withLock {
                val cached = pageCache.getOrPut(key) { CachedPages() }
                while (cached.titles.size < offset + limit && !cached.finished) {
                    val page = cached.nextPage
                    val result = when {
                        latest -> source.getLatestUpdates(page)
                        query.isEmpty() && filters.length() == 0 -> source.getPopularManga(page)
                        else -> {
                            // A fresh list per request: the extension keeps filter state in it.
                            val list = source.getFilterList()
                            ApkMangaFilters.apply(list, filters)
                            source.getSearchManga(page, query, list)
                        }
                    }
                    cached.titles += result.mangas.map { toTitle(it) }
                    cached.nextPage = page + 1
                    cached.finished = !result.hasNextPage || result.mangas.isEmpty()
                }
                while (pageCache.size > MAX_CACHED_QUERIES) pageCache.remove(pageCache.keys.first())
                JSONArray(cached.titles.drop(offset).take(limit))
            }
        }
    }

    suspend fun latest(limit: Int): JSONArray {
        if (!supportsLatest || limit <= 0) return JSONArray()
        return guarded("latest") { JSONArray(source.getLatestUpdates(1).mangas.take(limit.coerceAtMost(MAX_PAGE_SIZE)).map { toTitle(it) }) }
    }

    /** SearchFilterCatalog: the source's own filters; "Popular" / "Latest" as the catalogue's orders. */
    suspend fun filterCatalog(): JSONObject {
        val filters = guarded("filters") { ApkMangaFilters.describe(source.getFilterList()) }
        return JSONObject().apply {
            put("sortOptions", JSONArray().apply {
                put(JSONObject().put("id", SORT_POPULAR).put("title", "Popular"))
                if (supportsLatest) put(JSONObject().put("id", SORT_LATEST).put("title", "Latest"))
            })
            put("filters", filters)
        }
    }

    suspend fun getById(titleId: String): JSONObject {
        val manga = SManga.create().apply {
            url = titleId
            title = titleId
            listedThumbnails[titleId]?.let { thumbnail_url = it }
        }
        return guarded("details") {
            val details = source.getMangaUpdate(manga, emptyList(), fetchDetails = true, fetchChapters = false).manga()
            // Some extensions rewrite the URL while loading details; the title keeps the id it was
            // asked for - the catalogue, the library and downloads all know it by that one.
            toTitle(details, fallbackId = titleId).put("id", titleId)
        }
    }

    /** The chapters of a title, oldest first as Mihon lists them; scanlator groups become the group names. */
    suspend fun chapterList(titleId: String): JSONArray {
        val manga = SManga.create().apply {
            url = titleId
            title = titleId
            listedThumbnails[titleId]?.let { thumbnail_url = it }
        }
        return guarded("chapters") {
            val chapters = source.getMangaUpdate(manga, emptyList(), fetchDetails = false, fetchChapters = true).chapters()
            val out = JSONArray()
            for (chapter in chapters) {
                val url = runCatching { chapter.url }.getOrNull()?.takeIf(String::isNotBlank) ?: continue
                @Suppress("DEPRECATION")
                val number = runCatching { chapter.chapter_number }.getOrNull()
                    ?.takeIf { it.isFinite() && it >= 0f }
                    ?.let { chapter.number ?: it.toBigDecimal().setScale(3, java.math.RoundingMode.HALF_EVEN).stripTrailingZeros().toPlainString() }
                    ?: chapter.number?.takeIf { it.isNotBlank() && it != "nan" }
                    ?: (out.length() + 1).toString()
                val name = runCatching { chapter.name }.getOrNull()?.takeIf(String::isNotBlank) ?: url
                @Suppress("DEPRECATION")
                val scanlator = runCatching { chapter.scanlator }.getOrNull()?.takeIf(String::isNotBlank)
                    ?: chapter.scanlators.firstOrNull()?.takeIf(String::isNotBlank)
                val json = JSONObject().apply {
                    put("id", url)
                    put("number", number)
                    put("title", name)
                    put("scanlator", scanlator ?: JSONObject.NULL)
                    put("dateUploadedMs", if (chapter.date_upload > 0) chapter.date_upload else JSONObject.NULL)
                }
                chapterMeta[url] = json
                out.put(json)
            }
            out
        }
    }

    /** The pages of a chapter, in reading order, their image urls through the app's proxy. */
    suspend fun pageList(titleId: String, chapterId: String): JSONArray {
        val chapter = SChapter.create().apply {
            url = chapterId
            val meta = chapterMeta[chapterId]
            if (meta != null) {
                name = meta.optString("title", chapterId)
                // chapter_number is backed by number in the impl; either satisfies a source that reads it.
                @Suppress("DEPRECATION")
                chapter_number = meta.optString("number", "-1").toFloatOrNull() ?: -1f
            } else {
                name = chapterId
            }
        }
        return guarded("pages") {
            val pages = source.getPageList(chapter)
            val httpSource = source as? HttpSource
            val out = JSONArray()
            for (page in pages) {
                // The image address the source itself would fetch. Straight from the page when it
                // carries an absolute web url; otherwise - MangaDex parks a bare "/data/…" path
                // in imageUrl and a "<host>,<refresh-url>,<timestamp>" composite in url, and
                // builds the real address inside imageRequest (the client half of the HttpSource
                // contract: a reader fetches a page image through it) - from that request, whose
                // url is exactly what fetching the page through the source would ask for. The
                // composite also *starts with* "https://", so this must be tried BEFORE url:
                // taking url on an http prefix hands the host a comma-stuffed address that only
                // fails at DNS. A page the source cannot express as a web address at all is
                // skipped, as before.
                val image = page.imageUrl?.takeIf { it.startsWith("http") }
                    ?: httpSource?.let { src ->
                        runCatching { src.imageRequest(page).url.toString() }
                            .getOrNull()
                            ?.takeIf { it.startsWith("http") }
                    }
                    ?: page.url.takeIf { it.startsWith("http") }
                val url = image?.let { ApkImageProxy.wrap(id, it) }
                if (url == null) continue
                out.put(JSONObject().apply {
                    put("index", out.length())
                    put("url", url)
                })
            }
            out
        }
    }

    // --- Mihon -> shared/types.ts ------------------------------------------------------------------

    private fun toTitle(manga: SManga, fallbackId: String? = null): JSONObject {
        // Some extensions return a fresh SManga from the details call without its lateinit URL.
        val url = runCatching { manga.url }.getOrNull()?.takeIf(String::isNotBlank) ?: fallbackId.orEmpty()
        val title = runCatching { manga.title }.getOrNull()?.takeIf(String::isNotBlank) ?: url
        val pageUrl = runCatching { (source as? HttpSource)?.getMangaUrl(manga) }.getOrNull()?.takeIf { it.startsWith("http") }
        return JSONObject().apply {
            put("id", url)
            put("sourceId", id)
            put("originalName", title)
            val thumbnail = runCatching { manga.thumbnail_url }.getOrNull()?.takeIf(String::isNotBlank)
            if (thumbnail != null && url.isNotBlank()) listedThumbnails[url] = thumbnail
            val cover = thumbnail ?: listedThumbnails[url] ?: fallbackId?.let { listedThumbnails[it] }
            put("posterUrl", ApkImageProxy.cover(id, cover) ?: JSONObject.NULL)
            put("pageUrl", pageUrl ?: JSONObject.NULL)
            put("status", when (manga.status) {
                SManga.ONGOING -> "ongoing"
                SManga.COMPLETED, SManga.PUBLISHING_FINISHED -> "completed"
                else -> JSONObject.NULL
            })
            val description = runCatching { manga.description }.getOrNull()?.takeIf(String::isNotBlank)
            put("description", description ?: JSONObject.NULL)
            val genres = runCatching { manga.genres }.getOrNull()?.filterNot(String::isBlank).orEmpty()
            put("genres", JSONArray(genres))
            // A reading direction the source itself prefers, when it says so.
            put("readingDirection", when (runCatching { manga.readingMode }.getOrNull()) {
                SManga.ReadingMode.RightToLeft -> "rtl"
                SManga.ReadingMode.LeftToRight -> "ltr"
                SManga.ReadingMode.LongStrip -> "long_strip"
                else -> JSONObject.NULL
            })
            put("author", runCatching { manga.author }.getOrNull()?.takeIf(String::isNotBlank) ?: JSONObject.NULL)
        }
    }

    private suspend fun <T> guarded(operation: String, block: suspend () -> T): T {
        val work = scope.async { block() }
        try {
            return withTimeoutOrNull(OPERATION_TIMEOUT_MS) { work.await() }
                ?: throw ApkSourceException("${source.name} did not finish $operation within ${OPERATION_TIMEOUT_MS / 1000}s")
        } catch (error: CancellationException) {
            throw error
        } catch (error: ApkSourceException) {
            throw error
        } catch (error: LinkageError) {
            throw ApkSourceException("${source.name} needs something the app does not provide: ${error.message ?: error.javaClass.simpleName}", error)
        } catch (error: StackOverflowError) {
            throw ApkSourceException("${source.name} overflowed the stack during $operation", error)
        } catch (error: Throwable) {
            Log.d(TAG, "${source.name}: $operation failed", error)
            throw ApkSourceException("${source.name}: ${error.message ?: error.javaClass.simpleName}", error)
        } finally {
            work.cancel()
        }
    }

    private class CachedPages {
        val titles = mutableListOf<JSONObject>()
        var nextPage = 1
        var finished = false
    }

    companion object {
        private const val TAG = "ApkMangaSource"
        const val SORT_POPULAR = "popular"
        const val SORT_LATEST = "latest"
        private const val MAX_PAGE_SIZE = 100
        private const val MAX_CACHED_QUERIES = 12
        private const val OPERATION_TIMEOUT_MS = 90_000L
        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    }
}
