package com.github.catvod.utils;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.Enumeration;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/** 爬虫文件工具兼容桩（一个橙子自行实现，Windows 宿主版）。 */
public class FileUtil {

    public static File getCacheDir() {
        return Path.cache();
    }

    public static File getCacheFile(String fileName) {
        return new File(getCacheDir(), fileName);
    }

    public static File download() {
        return Path.download();
    }

    public static void write(File file, String data) {
        Path.write(file, data);
    }

    public static void write(File file, byte[] data) {
        Path.write(file, data);
    }

    public static String read(File file) {
        return Path.read(file);
    }

    public static String read(InputStream in) {
        return Path.read(in);
    }

    public static File chmod(File file) {
        return Path.chmod(file);
    }

    /** 桌面版不拉系统安装器/打开文件，只记日志（商店爬虫下 APK 在电脑上无意义）。 */
    public static void openFile(File file) {
        System.err.println("[FileUtil] openFile ignored on desktop: " + file);
    }

    public static void unzip(File target, File path) {
        try (ZipFile zip = new ZipFile(target)) {
            Enumeration<? extends ZipEntry> entries = zip.entries();
            String base = path.getCanonicalPath();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                File out = new File(path, entry.getName());
                // 防 zip 路径穿越
                if (!out.getCanonicalPath().startsWith(base)) continue;
                if (entry.isDirectory()) {
                    out.mkdirs();
                    continue;
                }
                if (out.getParentFile() != null) out.getParentFile().mkdirs();
                try (InputStream in = zip.getInputStream(entry);
                     FileOutputStream os = new FileOutputStream(out)) {
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = in.read(buf)) != -1) os.write(buf, 0, n);
                }
            }
        } catch (Throwable ignored) {
        }
    }

    public static String md5(File file) {
        try (InputStream in = new FileInputStream(file)) {
            MessageDigest digest = MessageDigest.getInstance("MD5");
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) digest.update(buf, 0, n);
            StringBuilder sb = new StringBuilder();
            for (byte b : digest.digest()) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Throwable e) {
            return "";
        }
    }
}
