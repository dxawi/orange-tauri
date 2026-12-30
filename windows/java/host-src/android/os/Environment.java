package android.os;

import java.io.File;

/**
 * 安卓 Environment 桩：外部存储映射到宿主数据目录 external/，
 * 爬虫写 token/缓存文件不会落到用户真实目录。
 */
public class Environment {
    public static final String MEDIA_MOUNTED = "mounted";
    public static final String DIRECTORY_MUSIC = "Music";
    public static final String DIRECTORY_PODCASTS = "Podcasts";
    public static final String DIRECTORY_RINGTONES = "Ringtones";
    public static final String DIRECTORY_ALARMS = "Alarms";
    public static final String DIRECTORY_NOTIFICATIONS = "Notifications";
    public static final String DIRECTORY_PICTURES = "Pictures";
    public static final String DIRECTORY_MOVIES = "Movies";
    public static final String DIRECTORY_DOWNLOADS = "Download";
    public static final String DIRECTORY_DCIM = "DCIM";
    public static final String DIRECTORY_DOCUMENTS = "Documents";

    private static File mkdir(File f) {
        if (!f.exists()) f.mkdirs();
        return f;
    }

    public static File getExternalStorageDirectory() {
        return mkdir(new File(com.github.catvod.utils.Path.root(), "external"));
    }

    public static File getExternalStoragePublicDirectory(String type) {
        return mkdir(new File(getExternalStorageDirectory(), type == null ? "" : type));
    }

    public static String getExternalStorageState() {
        return MEDIA_MOUNTED;
    }

    public static boolean isExternalStorageManager() {
        return true;
    }

    public static boolean isExternalStorageEmulated() {
        return false;
    }

    public static File getDataDirectory() {
        return com.github.catvod.utils.Path.root();
    }

    public static File getDownloadCacheDirectory() {
        return com.github.catvod.utils.Path.cache();
    }

    public static File getRootDirectory() {
        return com.github.catvod.utils.Path.root();
    }
}
