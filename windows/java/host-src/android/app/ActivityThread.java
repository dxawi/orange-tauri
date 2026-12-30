package android.app;

/** 安卓 ActivityThread 桩：爬虫工具常用它拿 Application。 */
public class ActivityThread {
    private static final Application APP = new Application();
    private static final ActivityThread INSTANCE = new ActivityThread();

    // 部分爬虫反射读这两个字段找当前 Activity/Application，缺了就报错走降级
    private Application mInitialApplication = APP;
    public final java.util.Map<Object, Object> mActivities = new java.util.HashMap<>();

    {
        mActivities.put(new Object(), new ActivityClientRecord());
    }

    public static class ActivityClientRecord {
        public Activity activity = new Activity();
        public android.content.Intent intent = new android.content.Intent();
        public boolean paused;
        public boolean stopped;
    }

    public static Application currentApplication() {
        return APP;
    }

    public static ActivityThread currentActivityThread() {
        return INSTANCE;
    }

    public Application getApplication() {
        return APP;
    }

    public static String currentPackageName() {
        return APP.getPackageName();
    }

    public static String currentProcessName() {
        return APP.getPackageName();
    }
}
