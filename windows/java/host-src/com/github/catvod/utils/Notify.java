package com.github.catvod.utils;

/** 爬虫提示兼容桩（一个橙子自行实现）：桌面版只记日志。 */
public class Notify {

    public static void show(String msg) {
        HostApp.toast(msg);
    }
}
