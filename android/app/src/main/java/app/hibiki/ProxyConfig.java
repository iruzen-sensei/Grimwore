package app.hibiki;

import android.os.Handler;
import android.os.Looper;
import androidx.webkit.ProxyController;
import androidx.webkit.WebViewFeature;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.ProxySelector;
import java.net.SocketAddress;
import java.net.URI;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.Executor;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Settings > Network's proxy, on Android: one mutable state shared by every OkHttp stack the app
 * has (Http.client for the app's own requests, NetworkHelper for the APK sources and images) plus
 * the WebView's own loads, applied live - no restart, and each new connection picks the change up.
 *
 * The accepted forms mirror desktop's exactly (main/network.ts): "http://host:port",
 * "https://host:port", "socks5://host:port", or a bare "host:port" (an HTTP proxy). Anything else,
 * including a malformed string, leaves the app direct: a bad setting must not take the app
 * offline, it must simply not be applied. The WebView is the one limit: Chromium's per-app proxy
 * is HTTP-only, so a SOCKS setting is honoured by OkHttp and skipped for the WebView (desktop's
 * Chromium, for comparison, speaks SOCKS; its Node half does not).
 */
public final class ProxyConfig {

    private static final Pattern SPEC = Pattern.compile("^(?:(https?|socks5)://)?([A-Za-z0-9.\\-]+|\\[[0-9a-fA-F:]+\\])(?::(\\d{1,5}))?$");

    /** The state every OkHttp client reads per connection; DIRECT until a setting arrives. */
    private static volatile List<Proxy> proxies = Collections.singletonList(Proxy.NO_PROXY);

    /** True when a spec parsed; false when it was left unapplied (malformed, or empty on purpose). */
    public static boolean applied;

    /** The one selector every OkHttp stack shares - see Http.client and NetworkHelper's builder. */
    public static final ProxySelector selector = new ProxySelector() {
        @Override
        public List<Proxy> select(URI uri) {
            return proxies;
        }

        @Override
        public void connectFailed(URI uri, SocketAddress address, IOException failure) {
            // OkHttp consults the next proxy of the list on its own; there is nothing to revise.
        }
    };

    /** Parses a setting into a proxy, or null when the app should stay direct. */
    static Proxy parse(String spec) {
        if (spec == null) return null;
        Matcher matcher = SPEC.matcher(spec.trim());
        if (!matcher.matches()) return null;
        String scheme = matcher.group(1) == null ? "http" : matcher.group(1).toLowerCase();
        String host = matcher.group(2);
        int port;
        try {
            port = Integer.parseInt(matcher.group(3) == null ? (scheme.equals("https") ? "443" : "80") : matcher.group(3));
        } catch (NumberFormatException e) {
            return null;
        }
        if (port < 1 || port > 65535) return null;
        if (host.startsWith("[")) host = host.substring(1, host.length() - 1);
        Proxy.Type type = scheme.equals("socks5") ? Proxy.Type.SOCKS : Proxy.Type.HTTP;
        return new Proxy(type, new InetSocketAddress(host, port));
    }

    /**
     * Applies a setting (empty or null clears it): OkHttp picks the state up on the next
     * connection, and the WebView's own loads - player pages, embeds, the images the page itself
     * asks for - are proxied too, once Chromium has reloaded a page into the new rule.
     */
    public static void apply(String spec) {
        Proxy proxy = parse(spec);
        applied = proxy != null;
        proxies = proxy == null
            ? Collections.singletonList(Proxy.NO_PROXY)
            : Collections.singletonList(proxy);
        try {
            applyToWebView(proxy);
        } catch (Throwable webview) {
            // The WebView's proxy is best-effort: an Android build without the
            // PROXY_OVERRIDE feature (or a unit-test JVM, where the webkit classes are stubs)
            // keeps the OkHttp side of the setting and goes on.
        }
    }

    /** The WebView's proxy, through androidx.webkit's ProxyController - the supported way to give
     * a WebView its own proxy, replacing the reflection hack on ProxyProperties. Only new loads
     * pick a rule up, and 127.0.0.1 must never be proxied: the app's own pages, scripts and files
     * are served from a loopback server (FilesServer). */
    private static void applyToWebView(Proxy proxy) {
        Handler main = new Handler(Looper.getMainLooper());
        Executor executor = command -> main.post(command);
        if (proxy == null) {
            ProxyController.getInstance().clearProxyOverride(executor, () -> {});
            return;
        }
        if (proxy.type() != Proxy.Type.HTTP) return; // Chromium's per-app proxy speaks HTTP only.
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) return;
        String address = ((InetSocketAddress) proxy.address()).getHostString() + ":" + ((InetSocketAddress) proxy.address()).getPort();
        // Fully qualified: androidx.webkit has a ProxyConfig of its own, and this class is ours.
        androidx.webkit.ProxyConfig config = new androidx.webkit.ProxyConfig.Builder()
            .addProxyRule(address)
            .addBypassRule("127.0.0.1")
            .addBypassRule("localhost")
            .addBypassRule("::1")
            .build();
        ProxyController.getInstance().setProxyOverride(config, executor, () -> {});
    }

    private ProxyConfig() {}
}
