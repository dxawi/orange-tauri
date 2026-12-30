package com.github.catvod.crawler;

import android.util.Log;

/** 爬虫日志桩类，供 jar 爬虫调用。日志走 stderr，不污染 stdout 协议。 */
public class SpiderDebug {

    public static void log(String msg) {
        Log.d("Spider", String.valueOf(msg));
    }

    public static void log(Throwable th) {
        Log.d("Spider", Log.getStackTraceString(th));
    }
}
