package android.webkit;

import java.net.URI;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/** 安卓 CookieManager 桩：进程内按 host 保存 cookie。 */
public class CookieManager {
    private static final CookieManager INSTANCE = new CookieManager();
    private final Map<String, Map<String, String>> cookies = new ConcurrentHashMap<>();
    private boolean acceptCookie = true;

    public static CookieManager getInstance() {
        return INSTANCE;
    }

    private String hostOf(String url) {
        try {
            String host = new URI(url).getHost();
            return host != null ? host : url;
        } catch (Throwable e) {
            return url;
        }
    }

    public String getCookie(String url) {
        if (url == null) return null;
        Map<String, String> hostCookies = cookies.get(hostOf(url));
        if (hostCookies == null || hostCookies.isEmpty()) return null;
        StringBuilder sb = new StringBuilder();
        for (Map.Entry<String, String> e : hostCookies.entrySet()) {
            if (sb.length() > 0) sb.append("; ");
            sb.append(e.getKey()).append('=').append(e.getValue());
        }
        return sb.toString();
    }

    public void setCookie(String url, String value) {
        if (url == null || value == null) return;
        String first = value.split(";", 2)[0].trim();
        int eq = first.indexOf('=');
        if (eq <= 0) return;
        String name = first.substring(0, eq).trim();
        String val = first.substring(eq + 1).trim();
        cookies.computeIfAbsent(hostOf(url), k -> new ConcurrentHashMap<>()).put(name, val);
    }

    public void setCookie(String url, String value, ValueCallback<Boolean> callback) {
        setCookie(url, value);
        if (callback != null) callback.onReceiveValue(true);
    }

    public void setAcceptCookie(boolean accept) {
        acceptCookie = accept;
    }

    public boolean acceptCookie() {
        return acceptCookie;
    }

    public void setAcceptThirdPartyCookies(WebView webView, boolean accept) {
    }

    public boolean acceptThirdPartyCookies(WebView webView) {
        return true;
    }

    public boolean hasCookies() {
        return !cookies.isEmpty();
    }

    public void removeAllCookies(ValueCallback<Boolean> callback) {
        cookies.clear();
        if (callback != null) callback.onReceiveValue(true);
    }

    public void removeSessionCookies(ValueCallback<Boolean> callback) {
        if (callback != null) callback.onReceiveValue(true);
    }

    public void removeAllCookie() {
        cookies.clear();
    }

    public void removeSessionCookie() {
    }

    public void flush() {
    }
}
