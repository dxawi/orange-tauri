package com.github.catvod.utils;

import java.net.URI;

/**
 * 宿主本地代理兼容桩（一个橙子自行实现），供 jar 爬虫拼代理播放地址。
 * 宿主在每次 init/call/proxy 前把当前站的 proxyUrl 注入 ThreadLocal；
 * 爬虫自起线程时 ThreadLocal 不传播，退回最近一次 init 的地址兜底。
 */
public class Proxy {

    private static final ThreadLocal<String> CURRENT = new ThreadLocal<>();
    private static volatile String fallback = "http://127.0.0.1:9978/proxy";

    /** 宿主注入当前站代理地址（形如 http://127.0.0.1:PORT/proxy?do=jar&site=KEY）。 */
    public static void setProxyUrl(String url) {
        if (url == null || url.isEmpty()) return;
        CURRENT.set(url);
        fallback = url;
    }

    public static void clearProxyUrl() {
        CURRENT.remove();
    }

    /** 爬虫拼播放地址用：Proxy.getUrl() + "?do=xxx&..." 或 "&..."。 */
    public static String getUrl() {
        String url = CURRENT.get();
        return url != null ? url : fallback;
    }

    public static int getPort() {
        try {
            int port = new URI(getUrl()).getPort();
            return port > 0 ? port : 9978;
        } catch (Throwable e) {
            return 9978;
        }
    }
}
