package android.content.pm;

public class ApplicationInfo extends PackageItemInfo {
    public static final int FLAG_SYSTEM = 1;
    public static final int FLAG_DEBUGGABLE = 2;
    public static final int FLAG_HAS_CODE = 4;
    public static final int FLAG_PERSISTENT = 8;
    public static final int FLAG_ALLOW_BACKUP = 32768;

    public String className;
    public String processName;
    public String sourceDir;
    public String publicSourceDir;
    public String dataDir;
    public String nativeLibraryDir;
    public int targetSdkVersion = 33;
    public int minSdkVersion = 21;
    public int flags;
    public int uid = 10000;
    public String[] splitSourceDirs;
    public boolean enabled = true;

    public ApplicationInfo() {
        packageName = "com.jianyingshi";
        sourceDir = com.github.catvod.utils.Path.root().getAbsolutePath();
        publicSourceDir = sourceDir;
        dataDir = sourceDir;
        nativeLibraryDir = sourceDir;
        processName = packageName;
    }
}
