package android.net;

import java.util.HashMap;
import java.util.Map;

/** 安卓 UrlQuerySanitizer 桩：解析 query 参数供 getValue 查询。 */
public class UrlQuerySanitizer {
    private final Map<String, String> values = new HashMap<>();

    public UrlQuerySanitizer() {
    }

    public UrlQuerySanitizer(String url) {
        parseUrl(url);
    }

    public void parseUrl(String url) {
        if (url == null) return;
        int q = url.indexOf('?');
        String query = q >= 0 ? url.substring(q + 1) : url;
        int hash = query.indexOf('#');
        if (hash >= 0) query = query.substring(0, hash);
        for (String pair : query.split("&")) {
            String[] kv = pair.split("=", 2);
            if (kv.length > 0 && !kv[0].isEmpty()) {
                values.put(Uri.decode(kv[0]), kv.length > 1 ? Uri.decode(kv[1]) : "");
            }
        }
    }

    public String getValue(String parameter) {
        return values.get(parameter);
    }

    public boolean hasParameter(String parameter) {
        return values.containsKey(parameter);
    }

    public void setAllowUnregisteredParamaters(boolean allowUnregisteredParamaters) {
    }

    public void registerParameter(String parameter) {
    }
}
