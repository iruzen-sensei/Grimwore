package app.hibiki;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.net.InetSocketAddress;
import java.net.Proxy;
import org.junit.Test;

/**
 * ProxyConfig's parser - the same setting strings desktop accepts (main/network.ts), each parsed
 * into exactly the OkHttp proxy it names, and every malformed one left as "stay direct" instead
 * of an exception or a half-built address.
 */
public class ProxyConfigTest {

    private static Object[] hostPort(Proxy proxy) {
        InetSocketAddress address = (InetSocketAddress) proxy.address();
        return new Object[] {proxy.type(), address.getHostString(), address.getPort()};
    }

    @Test
    public void parsesEveryAcceptedForm() {
        assertEquals("[HTTP, proxy.example.com, 8080]", java.util.Arrays.toString(hostPort(ProxyConfig.parse("proxy.example.com:8080"))));
        assertEquals("[HTTP, proxy.example.com, 8080]", java.util.Arrays.toString(hostPort(ProxyConfig.parse("http://proxy.example.com:8080"))));
        assertEquals("[HTTP, proxy.example.com, 443]", java.util.Arrays.toString(hostPort(ProxyConfig.parse("https://proxy.example.com"))));
        assertEquals("[SOCKS, proxy.example.com, 1080]", java.util.Arrays.toString(hostPort(ProxyConfig.parse("socks5://proxy.example.com:1080"))));
        // Whitespace around a pasted setting is not the setting.
        assertEquals("[HTTP, 127.0.0.1, 3128]", java.util.Arrays.toString(hostPort(ProxyConfig.parse("  127.0.0.1:3128 "))));
    }

    @Test
    public void anIPv6LiteralIsAHost() {
        Proxy proxy = ProxyConfig.parse("http://[::1]:8888");
        if (proxy == null) fail("expected a proxy");
        assertEquals(Proxy.Type.HTTP, proxy.type());
        assertEquals(8888, ((InetSocketAddress) proxy.address()).getPort());
    }

    @Test
    public void aMalformedSettingStaysDirect() {
        assertNull(ProxyConfig.parse(null));
        assertNull(ProxyConfig.parse(""));
        assertNull(ProxyConfig.parse("   "));
        assertNull(ProxyConfig.parse("not a proxy"));
        assertNull(ProxyConfig.parse("http://"));
        assertNull(ProxyConfig.parse("http://host:notaport"));
        assertNull(ProxyConfig.parse("http://host:0"));
        assertNull(ProxyConfig.parse("http://host:65536"));
        assertNull(ProxyConfig.parse("socks4://host:1080")); // only socks5, like desktop's Chromium
        assertNull(ProxyConfig.parse("http://user:pass@host:80")); // no credentials here, like desktop
    }

    @Test
    public void applyUpdatesTheSharedState() {
        ProxyConfig.apply("socks5://proxy.example.com:1080");
        assertTrue(ProxyConfig.applied);
        Proxy current = ProxyConfig.selector.select(java.net.URI.create("https://a.source/")).get(0);
        assertEquals(Proxy.Type.SOCKS, current.type());

        ProxyConfig.apply("   ");
        assertFalse(ProxyConfig.applied);
        assertEquals(Proxy.NO_PROXY, ProxyConfig.selector.select(java.net.URI.create("https://a.source/")).get(0));
    }
}
