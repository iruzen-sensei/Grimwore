package app.hibiki.apkhost

import java.net.InetSocketAddress
import java.io.IOException
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import java.util.regex.Pattern

/**
 * The --proxy setting this host was started with: Settings > Network's proxy, carried over from the
 * application (desktop: apkHost.ts; the Android app runs its extension APKs in-process and installs
 * the same selector there itself, see ProxyConfig.java in the Android sources). One state, read by
 * every OkHttp client the host builds (NetworkHelper's builder), set once at startup before the
 * first extension can make a call.
 *
 * The accepted forms mirror the application's exactly: "http://host:port", "https://host:port",
 * "socks5://host:port", or a bare "host:port" (an HTTP proxy). Anything else leaves the host
 * direct - a bad setting must not take its extension sources offline.
 */
object HostProxy {

    private val SPEC = Pattern.compile("^(?:(https?|socks5)://)?([A-Za-z0-9.\\-]+|\\[[0-9a-fA-F:]+\\])(?::(\\d{1,5}))?$")

    @Volatile
    private var proxies: List<Proxy> = listOf(Proxy.NO_PROXY)

    /** What NetworkHelper installs on every client it builds. */
    val selector: ProxySelector = object : ProxySelector() {
        override fun select(uri: URI): List<Proxy> = proxies
        override fun connectFailed(uri: URI, address: SocketAddress, failure: IOException) {
            // OkHttp consults the next proxy of the list on its own; nothing to revise.
        }
    }

    /** Parses and installs the setting. A missing or malformed one means direct: the one call
     * this host ever gets (its --proxy at startup) leaves nothing half-installed behind. */
    fun apply(spec: String?) {
        proxies = listOf(parse(spec) ?: Proxy.NO_PROXY)
    }

    fun parse(spec: String?): Proxy? {
        if (spec == null) return null
        val matcher = SPEC.matcher(spec.trim())
        if (!matcher.matches()) return null
        val scheme = (matcher.group(1) ?: "http").lowercase()
        val rawPort = matcher.group(3)
        val port = when {
            rawPort != null -> rawPort.toIntOrNull() ?: return null
            scheme == "https" -> 443
            else -> 80
        }
        if (port < 1 || port > 65535) return null
        var host = matcher.group(2)
        if (host.startsWith("[")) host = host.substring(1, host.length - 1)
        val type = if (scheme == "socks5") Proxy.Type.SOCKS else Proxy.Type.HTTP
        return Proxy(type, InetSocketAddress(host, port))
    }
}
