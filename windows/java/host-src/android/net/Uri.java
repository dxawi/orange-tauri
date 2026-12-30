package android.net;

import java.io.File;
import java.io.UnsupportedEncodingException;
import java.net.URI;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/** 安卓 Uri 桩：字符串实现，常用解析方法真做。 */
public class Uri {
    private final String uri;

    private Uri(String uri) {
        this.uri = uri == null ? "" : uri;
    }

    public static Uri parse(String uriString) {
        return new Uri(uriString);
    }

    public static Uri fromFile(File file) {
        return new Uri(file.toURI().toString());
    }

    public static String encode(String s) {
        return encode(s, null);
    }

    public static String encode(String s, String allow) {
        if (s == null) return null;
        try {
            String encoded = URLEncoder.encode(s, "UTF-8")
                    .replace("+", "%20")
                    .replace("%7E", "~");
            if (allow != null) {
                for (char c : allow.toCharArray()) {
                    encoded = encoded.replace(String.format("%%%02X", (int) c), String.valueOf(c));
                }
            }
            return encoded;
        } catch (UnsupportedEncodingException e) {
            return s;
        }
    }

    public static String decode(String s) {
        if (s == null) return null;
        try {
            return URLDecoder.decode(s, StandardCharsets.UTF_8.name());
        } catch (Throwable e) {
            return s;
        }
    }

    private URI parsed() {
        try {
            return new URI(uri);
        } catch (Throwable e) {
            return null;
        }
    }

    public String getScheme() {
        URI u = parsed();
        return u != null ? u.getScheme() : null;
    }

    public boolean isAbsolute() {
        return getScheme() != null;
    }

    public boolean isRelative() {
        return !isAbsolute();
    }

    public String getHost() {
        URI u = parsed();
        return u != null ? u.getHost() : null;
    }

    public int getPort() {
        URI u = parsed();
        return u != null ? u.getPort() : -1;
    }

    public String getAuthority() {
        URI u = parsed();
        return u != null ? u.getAuthority() : null;
    }

    public String getUserInfo() {
        URI u = parsed();
        return u != null ? u.getUserInfo() : null;
    }

    public String getPath() {
        URI u = parsed();
        if (u != null && u.getPath() != null) return u.getPath();
        String s = uri;
        int q = s.indexOf('?');
        if (q >= 0) s = s.substring(0, q);
        int scheme = s.indexOf("://");
        if (scheme >= 0) {
            int slash = s.indexOf('/', scheme + 3);
            return slash >= 0 ? s.substring(slash) : "";
        }
        return s;
    }

    public String getEncodedPath() {
        return getPath();
    }

    public String getQuery() {
        URI u = parsed();
        if (u != null) return u.getQuery();
        int q = uri.indexOf('?');
        if (q < 0) return null;
        String rest = uri.substring(q + 1);
        int hash = rest.indexOf('#');
        return hash >= 0 ? rest.substring(0, hash) : rest;
    }

    public String getEncodedQuery() {
        return getQuery();
    }

    public String getFragment() {
        URI u = parsed();
        return u != null ? u.getFragment() : null;
    }

    public String getSchemeSpecificPart() {
        URI u = parsed();
        return u != null ? u.getSchemeSpecificPart() : uri;
    }

    public String getLastPathSegment() {
        String path = getPath();
        if (path == null || path.isEmpty()) return null;
        String trimmed = path.endsWith("/") ? path.substring(0, path.length() - 1) : path;
        int slash = trimmed.lastIndexOf('/');
        String segment = slash >= 0 ? trimmed.substring(slash + 1) : trimmed;
        return segment.isEmpty() ? null : decode(segment);
    }

    public List<String> getPathSegments() {
        List<String> segments = new ArrayList<>();
        String path = getPath();
        if (path == null) return segments;
        for (String part : path.split("/")) {
            if (!part.isEmpty()) segments.add(decode(part));
        }
        return segments;
    }

    public String getQueryParameter(String key) {
        String query = getQuery();
        if (query == null) return null;
        for (String pair : query.split("&")) {
            String[] kv = pair.split("=", 2);
            if (decode(kv[0]).equals(key)) {
                return kv.length > 1 ? decode(kv[1]) : "";
            }
        }
        return null;
    }

    public Builder buildUpon() {
        Builder builder = new Builder();
        builder.uri = uri;
        return builder;
    }

    @Override
    public String toString() {
        return uri;
    }

    @Override
    public boolean equals(Object o) {
        return o instanceof Uri && uri.equals(((Uri) o).uri);
    }

    @Override
    public int hashCode() {
        return uri.hashCode();
    }

    public static class Builder {
        private String scheme;
        private String authority;
        private String path;
        private String query;
        private String fragment;
        private String uri;

        public Builder() {
        }

        public Builder scheme(String scheme) { this.scheme = scheme; return this; }
        public Builder authority(String authority) { this.authority = authority; return this; }
        public Builder encodedAuthority(String authority) { this.authority = authority; return this; }
        public Builder path(String path) { this.path = path; return this; }
        public Builder encodedPath(String path) { this.path = path; return this; }
        public Builder query(String query) { this.query = query; return this; }
        public Builder encodedQuery(String query) { this.query = query; return this; }
        public Builder fragment(String fragment) { this.fragment = fragment; return this; }
        public Builder encodedFragment(String fragment) { this.fragment = fragment; return this; }

        public Builder appendPath(String segment) {
            if (uri != null) {
                int q = uri.indexOf('?');
                String base = q >= 0 ? uri.substring(0, q) : uri;
                String rest = q >= 0 ? uri.substring(q) : "";
                uri = base.replaceAll("/$", "") + "/" + encode(segment) + rest;
            } else {
                path = (path == null ? "" : path.replaceAll("/$", "")) + "/" + encode(segment);
            }
            return this;
        }

        public Builder appendEncodedPath(String segment) {
            if (uri != null) {
                int q = uri.indexOf('?');
                String base = q >= 0 ? uri.substring(0, q) : uri;
                String rest = q >= 0 ? uri.substring(q) : "";
                uri = base.replaceAll("/$", "") + "/" + segment + rest;
            } else {
                path = (path == null ? "" : path.replaceAll("/$", "")) + "/" + segment;
            }
            return this;
        }

        public Builder appendQueryParameter(String key, String value) {
            String pair = encode(key) + "=" + encode(value);
            if (uri != null) {
                int hash = uri.indexOf('#');
                String base = hash >= 0 ? uri.substring(0, hash) : uri;
                String rest = hash >= 0 ? uri.substring(hash) : "";
                uri = base + (base.contains("?") ? "&" : "?") + pair + rest;
            } else {
                query = query == null ? pair : query + "&" + pair;
            }
            return this;
        }

        public Uri build() {
            if (uri != null) return new Uri(uri);
            StringBuilder sb = new StringBuilder();
            if (scheme != null) sb.append(scheme).append(':');
            if (authority != null) sb.append("//").append(authority);
            if (path != null) sb.append(path);
            if (query != null) sb.append('?').append(query);
            if (fragment != null) sb.append('#').append(fragment);
            return new Uri(sb.toString());
        }
    }
}
