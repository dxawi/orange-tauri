package com.github.catvod.utils;

import android.text.TextUtils;

/** 爬虫工具兼容桩（一个橙子自行实现），供 jar 爬虫调用。 */
public class Utils {

    public static void notify(String msg) {
        HostApp.toast(msg);
    }

    public static boolean isEmpty(String text) {
        return TextUtils.isEmpty(text);
    }

    public static String substring(String text) {
        return text == null ? "" : text;
    }

    public static String md5(String text) {
        return Util.md5(text);
    }

    public static void copy(String text) {
        Util.copy(text);
    }
}
