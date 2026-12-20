package eu.kanade.tachiyomi.source

/** A factory for creating manga sources at runtime, as Mihon's app-side source-api declares it. */
interface SourceFactory {
    /** Create a new copy of the sources. */
    fun createSources(): List<Source>
}
