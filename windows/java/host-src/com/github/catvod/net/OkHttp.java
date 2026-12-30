package com.github.catvod.net;

import java.io.IOException;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import java.util.Map;
import java.util.concurrent.TimeUnit;

import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

import okhttp3.Call;
import okhttp3.Dns;
import okhttp3.FormBody;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

/**
 * 宿主网络工具兼容桩（一个橙子自行实现，Windows 宿主版），供 jar 爬虫调用。
 * 爬虫站证书经常不规范，与手机版宿主一致放宽 TLS 校验，否则大量站直接连不上。
 */
public class OkHttp {

    private static final OkHttpClient CLIENT = build();

    private static OkHttpClient build() {
        OkHttpClient.Builder builder = new OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(20, TimeUnit.SECONDS)
                .writeTimeout(20, TimeUnit.SECONDS)
                .followRedirects(true)
                .followSslRedirects(true);
        applyEnvProxy(builder);
        try {
            TrustManager[] trustAll = new TrustManager[]{new X509TrustManager() {
                public void checkClientTrusted(X509Certificate[] chain, String authType) {
                }

                public void checkServerTrusted(X509Certificate[] chain, String authType) {
                }

                public X509Certificate[] getAcceptedIssuers() {
                    return new X509Certificate[0];
                }
            }};
            SSLContext ssl = SSLContext.getInstance("TLS");
            ssl.init(null, trustAll, new SecureRandom());
            builder.sslSocketFactory(ssl.getSocketFactory(), (X509TrustManager) trustAll[0]);
            builder.hostnameVerifier((hostname, session) -> true);
        } catch (Throwable ignored) {
        }
        return builder.build();
    }

    /**
     * 走系统代理环境变量（HTTPS_PROXY/https_proxy/ALL_PROXY）：开着代理软件的
     * 电脑上 jar 爬虫直连常被墙/被拦，Node/Python 侧都认 env 代理，Java 侧
     * 以前不认，肥猫这类 jar 站在代理环境下首页全空。带账号密码的代理一并处理。
     */
    private static void applyEnvProxy(OkHttpClient.Builder builder) {
        String raw = null;
        for (String key : new String[]{"HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy"}) {
            String v = System.getenv(key);
            if (v != null && !v.trim().isEmpty()) { raw = v.trim(); break; }
        }
        if (raw == null) return;
        try {
            java.net.URI uri = new java.net.URI(raw.contains("://") ? raw : "http://" + raw);
            if (uri.getHost() == null) return;
            int port = uri.getPort() > 0 ? uri.getPort() : 3128;
            builder.proxy(new java.net.Proxy(java.net.Proxy.Type.HTTP,
                    new java.net.InetSocketAddress(uri.getHost(), port)));
            String userInfo = uri.getUserInfo();
            if (userInfo != null && userInfo.contains(":")) {
                String[] parts = userInfo.split(":", 2);
                String user = java.net.URLDecoder.decode(parts[0], "UTF-8");
                String pass = java.net.URLDecoder.decode(parts[1], "UTF-8");
                builder.proxyAuthenticator((route, response) -> {
                    if (response.request().header("Proxy-Authorization") != null) return null;
                    String cred = okhttp3.Credentials.basic(user, pass);
                    return response.request().newBuilder()
                            .header("Proxy-Authorization", cred).build();
                });
            }
        } catch (Throwable ignored) {
        }
    }

    public static OkHttpClient client() {
        return CLIENT;
    }

    public static Dns safeDns() {
        return Dns.SYSTEM;
    }

    public static OkHttpClient.Builder getBuilder() {
        return CLIENT.newBuilder();
    }

    /** 同步 GET 返回 Response（商店爬虫下载文件用，调用方负责关闭）。 */
    public static Response newCall(String url) throws IOException {
        return newCall(url, null);
    }

    public static Response newCall(String url, String tag) throws IOException {
        Request.Builder builder = new Request.Builder().url(url)
                .header("User-Agent", "okhttp/3.12.0");
        if (tag != null) builder.tag(tag);
        return CLIENT.newCall(builder.build()).execute();
    }

    /** 按 tag 取消进行中的请求。 */
    public static void cancel(String tag) {
        if (tag == null) return;
        for (Call call : CLIENT.dispatcher().runningCalls()) {
            if (tag.equals(call.request().tag())) call.cancel();
        }
        for (Call call : CLIENT.dispatcher().queuedCalls()) {
            if (tag.equals(call.request().tag())) call.cancel();
        }
    }

    public static String string(String url) {
        return string(url, null);
    }

    public static String string(String url, Map<String, String> headers) {
        try {
            Request.Builder builder = new Request.Builder().url(url)
                    .header("User-Agent", "okhttp/3.12.0");
            if (headers != null) {
                for (Map.Entry<String, String> e : headers.entrySet()) {
                    builder.header(e.getKey(), e.getValue());
                }
            }
            try (Response resp = CLIENT.newCall(builder.build()).execute()) {
                return resp.body() != null ? resp.body().string() : "";
            }
        } catch (Throwable e) {
            return "";
        }
    }

    public static String post(String url, Map<String, String> params) {
        return post(url, params, null);
    }

    public static String post(String url, Map<String, String> params, Map<String, String> headers) {
        try {
            FormBody.Builder form = new FormBody.Builder();
            if (params != null) {
                for (Map.Entry<String, String> e : params.entrySet()) {
                    form.add(e.getKey(), e.getValue());
                }
            }
            Request.Builder builder = new Request.Builder().url(url)
                    .header("User-Agent", "okhttp/3.12.0")
                    .post(form.build());
            if (headers != null) {
                for (Map.Entry<String, String> e : headers.entrySet()) {
                    builder.header(e.getKey(), e.getValue());
                }
            }
            try (Response resp = CLIENT.newCall(builder.build()).execute()) {
                return resp.body() != null ? resp.body().string() : "";
            }
        } catch (Throwable e) {
            return "";
        }
    }

    /** 表单字符串 body 版（部分爬虫工具按此签名调用）。 */
    public static String post(String url, String body) {
        try {
            Request request = new Request.Builder().url(url)
                    .header("User-Agent", "okhttp/3.12.0")
                    .post(RequestBody.create(body == null ? "" : body,
                            MediaType.parse("application/x-www-form-urlencoded")))
                    .build();
            try (Response resp = CLIENT.newCall(request).execute()) {
                return resp.body() != null ? resp.body().string() : "";
            }
        } catch (Throwable e) {
            return "";
        }
    }

    public static String postJson(String url, String json) {
        try {
            RequestBody body = RequestBody.create(json == null ? "" : json,
                    MediaType.parse("application/json; charset=utf-8"));
            Request request = new Request.Builder().url(url)
                    .header("User-Agent", "okhttp/3.12.0")
                    .post(body)
                    .build();
            try (Response resp = CLIENT.newCall(request).execute()) {
                return resp.body() != null ? resp.body().string() : "";
            }
        } catch (Throwable e) {
            return "";
        }
    }
}
