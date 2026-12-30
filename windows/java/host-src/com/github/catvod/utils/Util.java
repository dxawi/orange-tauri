package com.github.catvod.utils;

import android.text.TextUtils;
import android.util.Base64;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/** 宿主工具兼容桩（一个橙子自行实现），供 jar 爬虫调用。 */
public class Util {

    public static String md5(String text) {
        try {
            MessageDigest digest = MessageDigest.getInstance("MD5");
            byte[] bytes = digest.digest(text.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte b : bytes) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    public static String base64Encode(String text) {
        return Base64.encodeToString(text.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
    }

    public static String base64Decode(String text) {
        return new String(Base64.decode(text, Base64.DEFAULT), StandardCharsets.UTF_8);
    }

    public static String encode(String text) {
        try {
            return URLEncoder.encode(text, "UTF-8");
        } catch (Exception e) {
            return text;
        }
    }

    /** 复制到剪贴板：桌面宿主只存进 ClipboardManager 桩，不动系统剪贴板。 */
    public static void copy(String text) {
        android.content.Context ctx = HostApp.context();
        if (ctx == null || text == null) return;
        android.content.ClipboardManager cm = (android.content.ClipboardManager)
                ctx.getSystemService(android.content.Context.CLIPBOARD_SERVICE);
        if (cm != null) cm.setPrimaryClip(android.content.ClipData.newPlainText("text", text));
    }

    public static boolean isEmpty(String text) {
        return TextUtils.isEmpty(text);
    }
}
