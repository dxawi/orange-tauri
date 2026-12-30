package android.provider;

import android.content.ContentResolver;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.UUID;

/**
 * 安卓 Settings 桩：ANDROID_ID 在数据目录生成一次并持久化，
 * 爬虫拿它当设备标识时跨启动稳定。
 */
public class Settings {

    private static String androidId() {
        try {
            File file = new File(com.github.catvod.utils.Path.root(), "android_id.txt");
            if (file.exists()) {
                String id = new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8).trim();
                if (!id.isEmpty()) return id;
            }
            String id = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
            Files.write(file.toPath(), id.getBytes(StandardCharsets.UTF_8));
            return id;
        } catch (Throwable e) {
            return "orange-windows-device";
        }
    }

    private static String value(String name) {
        if (Secure.ANDROID_ID.equals(name)) return androidId();
        return null;
    }

    public static class Secure {
        public static final String ANDROID_ID = "android_id";

        public static String getString(ContentResolver resolver, String name) {
            return value(name);
        }

        public static boolean putString(ContentResolver resolver, String name, String value) {
            return true;
        }

        public static int getInt(ContentResolver resolver, String name, int def) {
            return def;
        }
    }

    public static class Global {
        public static final String DEVICE_NAME = "device_name";

        public static String getString(ContentResolver resolver, String name) {
            return value(name);
        }

        public static boolean putString(ContentResolver resolver, String name, String value) {
            return true;
        }

        public static int getInt(ContentResolver resolver, String name, int def) {
            return def;
        }
    }

    public static class System {
        public static final String ANDROID_ID = "android_id";

        public static String getString(ContentResolver resolver, String name) {
            return value(name);
        }

        public static boolean putString(ContentResolver resolver, String name, String value) {
            return true;
        }

        public static int getInt(ContentResolver resolver, String name, int def) {
            return def;
        }
    }
}
