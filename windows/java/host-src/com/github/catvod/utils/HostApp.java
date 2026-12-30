package com.github.catvod.utils;

import android.app.Application;
import android.content.Context;

import java.lang.reflect.Method;

/** 宿主上下文获取（一个橙子自行实现）：供 jar 爬虫工具桩拿 Application。 */
class HostApp {

    private static Context cached;

    static Context context() {
        if (cached != null) return cached;
        try {
            Class<?> thread = Class.forName("android.app.ActivityThread");
            Method current = thread.getMethod("currentApplication");
            Application app = (Application) current.invoke(null);
            if (app != null) cached = app.getApplicationContext();
        } catch (Throwable ignored) {
        }
        return cached;
    }

    /** 桌面版没有 Toast UI，提示只落 stderr 日志。 */
    static void toast(String msg) {
        if (msg == null || msg.isEmpty()) return;
        System.err.println("[Notify] " + msg);
    }
}
