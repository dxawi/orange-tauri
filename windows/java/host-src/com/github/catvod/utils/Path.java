package com.github.catvod.utils;

import android.content.Context;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * 爬虫路径兼容桩（一个橙子自行实现，Windows 宿主版）。
 * 数据目录取环境变量 ORANGE_JAR_DATA，未设退回系统临时目录 orange-jarhost；
 * Electron 侧应把 userData 下的目录传进来，token/缓存才能跨启动保留。
 */
public class Path {

    private static File mkdir(File file) {
        if (file != null && !file.exists()) file.mkdirs();
        return file;
    }

    public static boolean exists(String path) {
        return path != null && new File(path).exists();
    }

    public static File root() {
        String data = System.getenv("ORANGE_JAR_DATA");
        if (data == null || data.isEmpty()) data = System.getProperty("orange.jar.data");
        if (data == null || data.isEmpty()) {
            data = new File(System.getProperty("java.io.tmpdir"), "orange-jarhost").getPath();
        }
        return mkdir(new File(data));
    }

    public static File root(String name) {
        return mkdir(new File(root(), name));
    }

    public static File cache() {
        return root("cache");
    }

    public static File files() {
        return root("files");
    }

    public static File files(String name) {
        return new File(files(), name);
    }

    public static File tv() {
        return root("tv");
    }

    /** 下载目录落在数据目录内，不往用户系统 Download 里写。 */
    public static File download() {
        return root("Download");
    }

    public static String rootPath() {
        return root().getAbsolutePath();
    }

    public static File create(File file) throws Exception {
        if (file.getParentFile() != null) mkdir(file.getParentFile());
        if (!file.exists()) file.createNewFile();
        if (!file.canWrite()) file.setWritable(true);
        return file;
    }

    public static File chmod(File file) {
        try {
            file.setReadable(true, false);
            file.setWritable(true, false);
            file.setExecutable(true, false);
        } catch (Throwable ignored) {
        }
        return file;
    }

    public static String read(File file) {
        try (InputStream in = new FileInputStream(file)) {
            return read(in);
        } catch (Throwable e) {
            return "";
        }
    }

    public static String read(String path) {
        return read(new File(path));
    }

    public static String read(InputStream in) {
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        } catch (Throwable e) {
            return "";
        }
    }

    public static File write(File file, String data) {
        return write(file, data == null ? new byte[0] : data.getBytes(StandardCharsets.UTF_8));
    }

    public static File write(File file, byte[] data) {
        try {
            if (file.getParentFile() != null) mkdir(file.getParentFile());
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(data);
            }
        } catch (Throwable ignored) {
        }
        return file;
    }

    public static void copy(File in, File out) {
        try (InputStream is = new FileInputStream(in)) {
            copy(is, out);
        } catch (Throwable ignored) {
        }
    }

    public static void copy(InputStream in, File out) {
        try {
            if (out.getParentFile() != null) mkdir(out.getParentFile());
            try (FileOutputStream os = new FileOutputStream(out)) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) != -1) os.write(buf, 0, n);
            }
        } catch (Throwable ignored) {
        }
    }

    public static void move(File in, File out) {
        if (in.renameTo(out)) return;
        copy(in, out);
        in.delete();
    }

    public static List<File> list(File dir) {
        List<File> result = new ArrayList<>();
        File[] files = dir != null ? dir.listFiles() : null;
        if (files != null) java.util.Collections.addAll(result, files);
        return result;
    }

    public static void clear(File dir) {
        File[] files = dir != null ? dir.listFiles() : null;
        if (files == null) return;
        for (File f : files) {
            if (f.isDirectory()) clear(f);
            f.delete();
        }
    }

    public static String asset(String fileName) {
        Context ctx = HostApp.context();
        if (ctx == null) return "";
        try (InputStream in = ctx.getAssets().open(fileName)) {
            return read(in);
        } catch (Throwable e) {
            return "";
        }
    }
}
