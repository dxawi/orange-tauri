package com.github.catvod.crawler;

import android.content.Context;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

import okhttp3.Dns;
import okhttp3.OkHttpClient;

/**
 * CatVod 爬虫接口规范（一个橙子自行重写的兼容桩类，Windows 宿主版）。
 * jar 爬虫 dex 转 class 后由 URLClassLoader 加载，类名约定 com.github.catvod.spider.*，
 * 父加载器优先保证本桩类与爬虫看到的是同一份。
 */
public abstract class Spider {

    /** 宿主注入：应用上下文与站点 key（新版爬虫会直接读，缺了就 NPE）。 */
    public Context mContext;
    public String siteKey;

    public void init(Context context) {
    }

    public void init(Context context, String extend) {
        init(context);
    }

    public String homeContent(boolean filter) {
        return "";
    }

    public String homeVideoContent() {
        return "";
    }

    public String categoryContent(String tid, String pg, boolean filter, HashMap<String, String> extend) {
        return "";
    }

    public String detailContent(List<String> ids) {
        return "";
    }

    public String searchContent(String key, boolean quick) {
        return "";
    }

    public String searchContent(String key, boolean quick, String pg) {
        return searchContent(key, quick);
    }

    public String playerContent(String flag, String id, List<String> vipFlags) {
        return "";
    }

    public String liveContent(String url) {
        return "";
    }

    public boolean manualVideoCheck() {
        return false;
    }

    public boolean isVideoFormat(String url) {
        return false;
    }

    /** 动作项执行：商店下载、网盘登录等列表项 action 由宿主转交这里。 */
    public String action(String action) {
        return "";
    }

    public Object[] proxy(Map<String, String> params) {
        return null;
    }

    public void destroy() {
    }

    // ---- 宿主静态方法：jar 爬虫的网络工具会反射/直接调用，缺了就 NoSuchMethodError ----

    /** 安全 DNS：桌面版用系统 DNS。 */
    public static Dns safeDns() {
        return Dns.SYSTEM;
    }

    /** 宿主共享 OkHttpClient（爬虫网络工具取不到时自己建）。 */
    public static OkHttpClient client() {
        return com.github.catvod.net.OkHttp.client();
    }

    /** 宿主代理：没有配置代理时返回 null（直连）。 */
    public static java.net.Proxy proxy() {
        return null;
    }

    /** 代理认证：没有配置时返回 null。 */
    public static java.net.Authenticator auth() {
        return null;
    }
}
