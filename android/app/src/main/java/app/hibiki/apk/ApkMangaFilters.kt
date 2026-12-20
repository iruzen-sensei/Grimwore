package app.hibiki.apk

import eu.kanade.tachiyomi.source.model.Filter
import org.json.JSONArray
import org.json.JSONObject

/**
 * A Mihon extension's runtime filter list as the app's source-defined filters, and the chosen
 * values applied back - the manga twin of ApkFilters, on the same position-addressed scheme
 * (see ApkFilters for the mapping table).
 */
internal object ApkMangaFilters {
    private const val ON = "on"

    fun describe(filters: List<Filter<*>>, prefix: String = "", titlePrefix: String = ""): JSONArray {
        val out = JSONArray()
        filters.forEachIndexed { index, filter ->
            val id = "$prefix$index"
            val title = titlePrefix + (runCatching { filter.name }.getOrNull() ?: "")
            when (filter) {
                is Filter.Select<*> -> out.put(def(id, title, "select", filter.values.mapIndexed { i, v -> option("$i", v.toString()) }
                    .filterIndexed { i, opt -> !(i == 0 && isPlaceholder(opt.getString("title"))) }))
                is Filter.Sort -> out.put(def(id, title, "select", filter.values.mapIndexed { i, v -> option("$i", v) }).put("directional", true))
                is Filter.Text -> out.put(def(id, title, "text"))
                is Filter.CheckBox -> out.put(def(id, title, "select", listOf(option(ON, title))))
                is Filter.TriState -> out.put(def(id, title, "tristate", listOf(option(ON, title))))
                is Filter.Group<*> -> {
                    val children = filter.state.filterIsInstance<Filter<*>>()
                    val options = children.mapIndexed { i, child -> option("$i", runCatching { child.name }.getOrNull() ?: "$i") }
                    when {
                        children.isNotEmpty() && children.all { it is Filter.CheckBox } -> out.put(def(id, title, "multi", options))
                        children.isNotEmpty() && children.all { it is Filter.TriState } -> out.put(def(id, title, "tristate", options))
                        else -> describe(children, "$id.", if (title.isBlank()) "" else "$title: ").let { nested ->
                            for (i in 0 until nested.length()) out.put(nested.get(i))
                        }
                    }
                }
                else -> Unit
            }
        }
        return out
    }

    /** Applies [values] (FilterValues, by the ids [describe] gave) onto [filters]; malformed values are ignored. */
    @Suppress("UNCHECKED_CAST")
    fun apply(filters: List<Filter<*>>, values: JSONObject, prefix: String = "") {
        if (values.length() == 0) return
        filters.forEachIndexed { index, filter ->
            val id = "$prefix$index"
            val value = values.opt(id)
            when (filter) {
                is Filter.Select<*> -> (value as? String)?.toIntOrNull()?.takeIf { it in filter.values.indices }
                    ?.let { (filter as Filter<Int>).state = it }
                is Filter.Sort -> (value as? JSONObject)?.let { pick ->
                    val ascending = pick.optJSONArray("include")?.optString(0)?.toIntOrNull()
                    val descending = pick.optJSONArray("exclude")?.optString(0)?.toIntOrNull()
                    val chosen = ascending ?: descending
                    if (chosen != null && chosen in filter.values.indices) {
                        (filter as Filter<Filter.Sort.Selection?>).state = Filter.Sort.Selection(chosen, ascending != null)
                    }
                }
                is Filter.Text -> (value as? String)?.let { filter.state = it }
                is Filter.CheckBox -> if (value == ON) filter.state = true
                is Filter.TriState -> (value as? JSONObject)?.let { filter.state = triState(it, ON) }
                is Filter.Group<*> -> {
                    val children = filter.state.filterIsInstance<Filter<*>>()
                    when {
                        children.isNotEmpty() && children.all { it is Filter.CheckBox } -> (value as? JSONArray)?.let { picked ->
                            val chosen = (0 until picked.length()).mapNotNull { picked.optString(it).toIntOrNull() }.toSet()
                            children.forEachIndexed { i, child -> (child as Filter.CheckBox).state = i in chosen }
                        }
                        children.isNotEmpty() && children.all { it is Filter.TriState } -> (value as? JSONObject)?.let { picked ->
                            children.forEachIndexed { i, child -> (child as Filter.TriState).state = triState(picked, "$i") }
                        }
                        else -> apply(children, values, "$id.")
                    }
                }
                else -> Unit
            }
        }
    }

    /** A stable text form of [values], for keying result pages. */
    fun cacheKey(values: JSONObject): String =
        values.keys().asSequence().sorted().joinToString("|") { "$it=${values.opt(it)}" }

    private fun triState(picked: JSONObject, option: String): Int = when {
        picked.optJSONArray("include")?.let { list -> (0 until list.length()).any { list.optString(it) == option } } == true -> Filter.TriState.STATE_INCLUDE
        picked.optJSONArray("exclude")?.let { list -> (0 until list.length()).any { list.optString(it) == option } } == true -> Filter.TriState.STATE_EXCLUDE
        else -> Filter.TriState.STATE_IGNORE
    }

    /** The same "no choice" words as ApkFilters; sources localize them. */
    private val PLACEHOLDER = Regex(
        """^\s*(<[^>]*>|[-–—_.\s]*|any|all|none|select|choose|default|not selected|все|всё|любой|любая|любое|любые|не выбрано|выбрать|выберите|по умолчанию|усі|будь-який|оберіть)\s*$""",
        RegexOption.IGNORE_CASE,
    )

    private fun isPlaceholder(title: String): Boolean = PLACEHOLDER.matches(title)

    private fun def(id: String, title: String, type: String, options: List<JSONObject>? = null) = JSONObject().apply {
        put("id", id)
        put("title", title)
        put("type", type)
        if (options != null) put("options", JSONArray(options))
    }

    private fun option(id: String, title: String): JSONObject = JSONObject().put("id", id).put("title", title)
}
