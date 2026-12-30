package android.content.pm;

public class PackageInfo {
    public String packageName = "com.jianyingshi";
    public int versionCode = 1;
    public String versionName = "1.0";
    public ApplicationInfo applicationInfo = new ApplicationInfo();
    public long firstInstallTime = System.currentTimeMillis();
    public long lastUpdateTime = System.currentTimeMillis();
    public String[] requestedPermissions;
    public int[] requestedPermissionsFlags;
}
