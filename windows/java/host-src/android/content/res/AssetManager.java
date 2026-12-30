package android.content.res;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/**
 * 安卓 AssetManager 桩：宿主 init 时登记爬虫 jar 路径，
 * open(name) 先查数据目录 assets/，再查各 jar 的 assets/ 条目。
 */
public class AssetManager {
    public static final int ACCESS_UNKNOWN = 0;
    public static final int ACCESS_RANDOM = 1;
    public static final int ACCESS_STREAMING = 2;
    public static final int ACCESS_BUFFER = 3;

    private static final List<File> REGISTERED_JARS = new CopyOnWriteArrayList<>();

    /** 宿主内部用：登记爬虫原始 jar，供 assets 读取。 */
    public static void registerJar(File jarFile) {
        if (jarFile != null && !REGISTERED_JARS.contains(jarFile)) {
            REGISTERED_JARS.add(jarFile);
        }
    }

    public InputStream open(String fileName) throws IOException {
        File local = new File(com.github.catvod.utils.Path.root(), "assets/" + fileName);
        if (local.isFile()) return new FileInputStream(local);
        for (File jar : REGISTERED_JARS) {
            try (ZipFile zip = new ZipFile(jar)) {
                ZipEntry entry = zip.getEntry("assets/" + fileName);
                if (entry == null) entry = zip.getEntry(fileName);
                if (entry != null) {
                    try (InputStream in = zip.getInputStream(entry)) {
                        return new ByteArrayInputStream(in.readAllBytes());
                    }
                }
            } catch (Throwable ignored) {
            }
        }
        throw new IOException("asset not found: " + fileName);
    }

    public InputStream open(String fileName, int accessMode) throws IOException {
        return open(fileName);
    }

    public String[] list(String path) {
        File dir = new File(com.github.catvod.utils.Path.root(), "assets/" + path);
        String[] names = dir.list();
        return names == null ? new String[0] : names;
    }

    public void close() {
    }
}
