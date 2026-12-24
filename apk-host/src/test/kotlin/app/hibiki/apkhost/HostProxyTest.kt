package app.hibiki.apkhost

import java.net.Proxy
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/**
 * HostProxy's parser: the same setting strings the application accepts (and Android's ProxyConfig
 * with it), each parsed into exactly the OkHttp proxy it names, and every malformed one left as
 * "stay direct" rather than an exception or a half-built address.
 */
class HostProxyTest {

    @Test
    fun parsesEveryAcceptedForm() {
        assertEquals("[HTTP, proxy.example.com, 8080]", parse("proxy.example.com:8080"))
        assertEquals("[HTTP, proxy.example.com, 8080]", parse("http://proxy.example.com:8080"))
        assertEquals("[HTTP, proxy.example.com, 443]", parse("https://proxy.example.com"))
        assertEquals("[SOCKS, proxy.example.com, 1080]", parse("socks5://proxy.example.com:1080"))
        // Whitespace around a pasted setting is not the setting.
        assertEquals("[HTTP, 127.0.0.1, 3128]", parse("  127.0.0.1:3128 "))
    }

    @Test
    fun anIPv6LiteralIsAHost() {
        val proxy = HostProxy.parse("http://[::1]:8888")
        assertEquals(Proxy.Type.HTTP, proxy?.type())
        assertEquals(8888, (proxy?.address() as java.net.InetSocketAddress).port)
    }

    @Test
    fun aMalformedSettingIsIgnoredNotFatal() {
        assertNull(HostProxy.parse(null))
        assertNull(HostProxy.parse(""))
        assertNull(HostProxy.parse("not a proxy"))
        assertNull(HostProxy.parse("http://host:notaport"))
        assertNull(HostProxy.parse("http://host:0"))
        assertNull(HostProxy.parse("http://host:65536"))
        assertNull(HostProxy.parse("socks4://host:1080")) // only socks5, like everywhere else
        assertNull(HostProxy.parse("http://user:pass@host:80")) // no credentials, like everywhere else
    }

    @Test
    fun applyInstallsTheStateTheSelectorReads() {
        HostProxy.apply("socks5://proxy.example.com:1080")
        val selected = HostProxy.selector.select(java.net.URI("https://a.source/"))
        assertEquals(1, selected.size)
        assertEquals(Proxy.Type.SOCKS, selected[0].type())

        // A missing or malformed setting means direct - and leaves the state that way, so a
        // test or startup call can never leave a half-installed proxy behind for the next one.
        HostProxy.apply("   ")
        assertEquals(Proxy.NO_PROXY, HostProxy.selector.select(java.net.URI("https://a.source/"))[0])
        HostProxy.apply("socks5://proxy.example.com:1080")
        assertEquals(Proxy.Type.SOCKS, HostProxy.selector.select(java.net.URI("https://a.source/"))[0].type())
        HostProxy.apply(null)
        assertEquals(Proxy.NO_PROXY, HostProxy.selector.select(java.net.URI("https://a.source/"))[0])
    }

    private fun parse(spec: String): String {
        val proxy = HostProxy.parse(spec)!!
        val address = proxy.address() as java.net.InetSocketAddress
        return "[${proxy.type()}, ${address.hostString}, ${address.port}]"
    }
}
