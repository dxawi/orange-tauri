package android.content;

import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.res.AssetManager;
import android.content.res.Resources;
import android.graphics.drawable.Drawable;
import android.net.wifi.WifiManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 安卓 Context 桩（Windows 宿主版）：目录全部落在宿主数据目录，
 * SharedPreferences 以 properties 文件持久化（带类型前缀），跨启动保留。
 */
public class Context {

    public static final int MODE_PRIVATE = 0;
    public static final int MODE_WORLD_READABLE = 1;
    public static final int MODE_WORLD_WRITEABLE = 2;
    public static final int MODE_APPEND = 0x8000;

    public static final String POWER_SERVICE = "power";
    public static final String WINDOW_SERVICE = "window";
    public static final String LAYOUT_INFLATER_SERVICE = "layout_inflater";
    public static final String ACCOUNT_SERVICE = "account";
    public static final String ACTIVITY_SERVICE = "activity";
    public static final String ALARM_SERVICE = "alarm";
    public static final String NOTIFICATION_SERVICE = "notification";
    public static final String ACCESSIBILITY_SERVICE = "accessibility";
    public static final String KEYGUARD_SERVICE = "keyguard";
    public static final String LOCATION_SERVICE = "location";
    public static final String SEARCH_SERVICE = "search";
    public static final String SENSOR_SERVICE = "sensor";
    public static final String STORAGE_SERVICE = "storage";
    public static final String WALLPAPER_SERVICE = "wallpaper";
    public static final String VIBRATOR_SERVICE = "vibrator";
    public static final String CONNECTIVITY_SERVICE = "connectivity";
    public static final String WIFI_SERVICE = "wifi";
    public static final String AUDIO_SERVICE = "audio";
    public static final String TELEPHONY_SERVICE = "phone";
    public static final String CLIPBOARD_SERVICE = "clipboard";
    public static final String INPUT_METHOD_SERVICE = "input_method";
    public static final String UI_MODE_SERVICE = "uimode";
    public static final String DOWNLOAD_SERVICE = "download";
    public static final String BATTERY_SERVICE = "batterymanager";
    public static final String JOB_SCHEDULER_SERVICE = "jobscheduler";
    public static final String MEDIA_SESSION_SERVICE = "media_session";
    public static final String DISPLAY_SERVICE = "display";
    public static final String USER_SERVICE = "user";
    public static final String APP_OPS_SERVICE = "appops";
    public static final String CAMERA_SERVICE = "camera";
    public static final String TELECOM_SERVICE = "telecom";
    public static final String FINGERPRINT_SERVICE = "fingerprint";

    public static final int BIND_AUTO_CREATE = 1;

    private static final Map<String, SharedPreferences> PREFS_CACHE = new ConcurrentHashMap<>();
    private final ClipboardManager clipboard = new ClipboardManager();
    private final WifiManager wifi = new WifiManager();
    private final PackageManager packageManager = new PackageManager();
    private final Resources resources = new Resources();
    private final ContentResolver contentResolver = new ContentResolver();
    private final AssetManager assets = new AssetManager();

    public Context getApplicationContext() {
        return this;
    }

    public String getPackageName() {
        return "com.jianyingshi";
    }

    public String getPackageCodePath() {
        return com.github.catvod.utils.Path.root().getAbsolutePath();
    }

    public ApplicationInfo getApplicationInfo() {
        try {
            return packageManager.getApplicationInfo(getPackageName(), 0);
        } catch (PackageManager.NameNotFoundException e) {
            return new ApplicationInfo();
        }
    }

    public PackageManager getPackageManager() {
        return packageManager;
    }

    public Resources getResources() {
        return resources;
    }

    public AssetManager getAssets() {
        return assets;
    }

    public ContentResolver getContentResolver() {
        return contentResolver;
    }

    public ClassLoader getClassLoader() {
        return Context.class.getClassLoader();
    }

    public Looper getMainLooper() {
        return Looper.getMainLooper();
    }

    private File mkdir(File f) {
        if (!f.exists()) f.mkdirs();
        return f;
    }

    public File getFilesDir() {
        return mkdir(new File(com.github.catvod.utils.Path.root(), "files"));
    }

    public File getCacheDir() {
        return mkdir(new File(com.github.catvod.utils.Path.root(), "cache"));
    }

    public File getCodeCacheDir() {
        return getCacheDir();
    }

    public File getDataDir() {
        return com.github.catvod.utils.Path.root();
    }

    public File getNoBackupFilesDir() {
        return getFilesDir();
    }

    public File getExternalFilesDir(String type) {
        File base = mkdir(new File(com.github.catvod.utils.Path.root(), "external-files"));
        return type == null ? base : mkdir(new File(base, type));
    }

    public File[] getExternalFilesDirs(String type) {
        return new File[]{getExternalFilesDir(type)};
    }

    public File getExternalCacheDir() {
        return mkdir(new File(com.github.catvod.utils.Path.root(), "external-cache"));
    }

    public File[] getExternalCacheDirs() {
        return new File[]{getExternalCacheDir()};
    }

    public File getObbDir() {
        return getExternalFilesDir(null);
    }

    public File getDir(String name, int mode) {
        return mkdir(new File(com.github.catvod.utils.Path.root(), "app_" + name));
    }

    public File getFileStreamPath(String name) {
        return new File(getFilesDir(), name);
    }

    public FileInputStream openFileInput(String name) throws IOException {
        return new FileInputStream(getFileStreamPath(name));
    }

    public FileOutputStream openFileOutput(String name, int mode) throws IOException {
        return new FileOutputStream(getFileStreamPath(name), (mode & MODE_APPEND) != 0);
    }

    public boolean deleteFile(String name) {
        return getFileStreamPath(name).delete();
    }

    public String[] fileList() {
        String[] list = getFilesDir().list();
        return list == null ? new String[0] : list;
    }

    public SharedPreferences getSharedPreferences(String name, int mode) {
        return PREFS_CACHE.computeIfAbsent(name, FilePrefs::new);
    }

    public Object getSystemService(String name) {
        if (CLIPBOARD_SERVICE.equals(name)) return clipboard;
        if (WIFI_SERVICE.equals(name)) return wifi;
        return null;
    }

    @SuppressWarnings("unchecked")
    public <T> T getSystemService(Class<T> serviceClass) {
        if (serviceClass == ClipboardManager.class) return (T) clipboard;
        if (serviceClass == WifiManager.class) return (T) wifi;
        return null;
    }

    public void startActivity(Intent intent) {
        System.err.println("[Context] startActivity ignored on desktop: "
                + (intent != null ? intent.getAction() + " " + intent.getData() : null));
    }

    public void startActivity(Intent intent, Bundle options) {
        startActivity(intent);
    }

    public void startActivities(Intent[] intents) {
    }

    public void sendBroadcast(Intent intent) {
    }

    public Intent registerReceiver(BroadcastReceiver receiver, IntentFilter filter) {
        return null;
    }

    public Intent registerReceiver(BroadcastReceiver receiver, IntentFilter filter, int flags) {
        return null;
    }

    public void unregisterReceiver(BroadcastReceiver receiver) {
    }

    public boolean bindService(Intent service, ServiceConnection conn, int flags) {
        return false;
    }

    public void unbindService(ServiceConnection conn) {
    }

    public ComponentName startService(Intent service) {
        return null;
    }

    public boolean stopService(Intent service) {
        return false;
    }

    public int checkSelfPermission(String permission) {
        return PackageManager.PERMISSION_GRANTED;
    }

    public int checkPermission(String permission, int pid, int uid) {
        return PackageManager.PERMISSION_GRANTED;
    }

    public String getString(int resId) {
        return "";
    }

    public String getString(int resId, Object... formatArgs) {
        return "";
    }

    public CharSequence getText(int resId) {
        return "";
    }

    public int getColor(int resId) {
        return 0xFF000000;
    }

    public Drawable getDrawable(int resId) {
        return new android.graphics.drawable.ColorDrawable(0);
    }

    public Context createPackageContext(String packageName, int flags) {
        return this;
    }

    public Handler getMainThreadHandler() {
        return new Handler(Looper.getMainLooper());
    }

    /** 文件持久化的 SharedPreferences：值带类型前缀存 properties。 */
    static class FilePrefs implements SharedPreferences {
        private final File file;
        private final Map<String, Object> values = new HashMap<>();

        FilePrefs(String name) {
            String safe = name.replaceAll("[^A-Za-z0-9._-]", "_");
            File dir = new File(com.github.catvod.utils.Path.root(), "shared_prefs");
            if (!dir.exists()) dir.mkdirs();
            this.file = new File(dir, safe + ".properties");
            load();
        }

        private synchronized void load() {
            if (!file.exists()) return;
            Properties props = new Properties();
            try (InputStream in = Files.newInputStream(file.toPath())) {
                props.load(new java.io.InputStreamReader(in, StandardCharsets.UTF_8));
            } catch (Throwable e) {
                return;
            }
            for (String key : props.stringPropertyNames()) {
                String raw = props.getProperty(key);
                if (raw == null || raw.length() < 2) continue;
                String type = raw.substring(0, 2);
                String body = raw.substring(2);
                try {
                    switch (type) {
                        case "s:": values.put(key, body); break;
                        case "i:": values.put(key, Integer.parseInt(body)); break;
                        case "l:": values.put(key, Long.parseLong(body)); break;
                        case "f:": values.put(key, Float.parseFloat(body)); break;
                        case "b:": values.put(key, Boolean.parseBoolean(body)); break;
                        case "t:":
                            Set<String> set = new HashSet<>();
                            if (!body.isEmpty()) {
                                for (String item : body.split("\u0001", -1)) set.add(item);
                            }
                            values.put(key, set);
                            break;
                        default: values.put(key, raw);
                    }
                } catch (Throwable ignored) {
                }
            }
        }

        private synchronized boolean save() {
            Properties props = new Properties();
            for (Map.Entry<String, Object> e : values.entrySet()) {
                Object v = e.getValue();
                if (v == null) continue;
                if (v instanceof String) props.setProperty(e.getKey(), "s:" + v);
                else if (v instanceof Integer) props.setProperty(e.getKey(), "i:" + v);
                else if (v instanceof Long) props.setProperty(e.getKey(), "l:" + v);
                else if (v instanceof Float) props.setProperty(e.getKey(), "f:" + v);
                else if (v instanceof Boolean) props.setProperty(e.getKey(), "b:" + v);
                else if (v instanceof Set) {
                    StringBuilder sb = new StringBuilder("t:");
                    boolean first = true;
                    for (Object item : (Set<?>) v) {
                        if (!first) sb.append('\u0001');
                        first = false;
                        sb.append(item);
                    }
                    props.setProperty(e.getKey(), sb.toString());
                } else props.setProperty(e.getKey(), "s:" + v);
            }
            try {
                File tmp = new File(file.getParentFile(), file.getName() + ".tmp");
                try (OutputStream out = Files.newOutputStream(tmp.toPath())) {
                    props.store(new java.io.OutputStreamWriter(out, StandardCharsets.UTF_8), null);
                }
                Files.move(tmp.toPath(), file.toPath(),
                        java.nio.file.StandardCopyOption.REPLACE_EXISTING);
                return true;
            } catch (Throwable e) {
                return false;
            }
        }

        public synchronized Map<String, ?> getAll() {
            return new HashMap<>(values);
        }

        public synchronized String getString(String key, String defValue) {
            Object v = values.get(key);
            return v == null ? defValue : String.valueOf(v);
        }

        @SuppressWarnings("unchecked")
        public synchronized Set<String> getStringSet(String key, Set<String> defValues) {
            Object v = values.get(key);
            return v instanceof Set ? new HashSet<>((Set<String>) v) : defValues;
        }

        public synchronized int getInt(String key, int defValue) {
            Object v = values.get(key);
            return v instanceof Number ? ((Number) v).intValue() : defValue;
        }

        public synchronized long getLong(String key, long defValue) {
            Object v = values.get(key);
            return v instanceof Number ? ((Number) v).longValue() : defValue;
        }

        public synchronized float getFloat(String key, float defValue) {
            Object v = values.get(key);
            return v instanceof Number ? ((Number) v).floatValue() : defValue;
        }

        public synchronized boolean getBoolean(String key, boolean defValue) {
            Object v = values.get(key);
            return v instanceof Boolean ? (Boolean) v : defValue;
        }

        public synchronized boolean contains(String key) {
            return values.containsKey(key);
        }

        public Editor edit() {
            return new EditorImpl();
        }

        public void registerOnSharedPreferenceChangeListener(OnSharedPreferenceChangeListener listener) {
        }

        public void unregisterOnSharedPreferenceChangeListener(OnSharedPreferenceChangeListener listener) {
        }

        class EditorImpl implements Editor {
            private final Map<String, Object> pending = new HashMap<>();
            private boolean clearAll;

            public Editor putString(String key, String value) { pending.put(key, value); return this; }
            public Editor putStringSet(String key, Set<String> values) {
                pending.put(key, values == null ? null : new HashSet<>(values)); return this;
            }
            public Editor putInt(String key, int value) { pending.put(key, value); return this; }
            public Editor putLong(String key, long value) { pending.put(key, value); return this; }
            public Editor putFloat(String key, float value) { pending.put(key, value); return this; }
            public Editor putBoolean(String key, boolean value) { pending.put(key, value); return this; }
            public Editor remove(String key) { pending.put(key, null); return this; }
            public Editor clear() { clearAll = true; return this; }

            public boolean commit() {
                synchronized (FilePrefs.this) {
                    if (clearAll) values.clear();
                    for (Map.Entry<String, Object> e : pending.entrySet()) {
                        if (e.getValue() == null) values.remove(e.getKey());
                        else values.put(e.getKey(), e.getValue());
                    }
                    return save();
                }
            }

            public void apply() {
                commit();
            }
        }
    }
}
