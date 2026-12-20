package eu.kanade.tachiyomi.animesource.model


open class AnimesPage(open val animes: List<SAnime>, open val hasNextPage: Boolean) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is AnimesPage) return false
        if (animes != other.animes) return false
        if (hasNextPage != other.hasNextPage) return false
        return true
    }

    override fun hashCode(): Int {
        var result = animes.hashCode()
        result = 31 * result + hasNextPage.hashCode()
        return result
    }

    override fun toString(): String {
        return "AnimesPage(animes=$animes, hasNextPage=$hasNextPage)"
    }

    // KMK -->
    // Additional methods to mimic data class behavior
    operator fun component1() = animes
    operator fun component2() = hasNextPage
    // KMK <--
}
