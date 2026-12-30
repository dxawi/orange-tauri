package android.content.pm;

import android.content.Intent;

import java.util.Collections;
import java.util.List;

public class PackageManager {
    public static final int PERMISSION_GRANTED = 0;
    public static final int PERMISSION_DENIED = -1;
    public static final int GET_ACTIVITIES = 1;
    public static final int GET_SERVICES = 4;
    public static final int GET_PROVIDERS = 8;
    public static final int GET_PERMISSIONS = 4096;
    public static final int GET_META_DATA = 128;
    public static final int GET_SIGNATURES = 64;
    public static final int MATCH_ALL = 0x00020000;
    public static final String FEATURE_WIFI = "android.hardware.wifi";
    public static final String FEATURE_CAMERA = "android.hardware.camera";

    public static class NameNotFoundException extends Exception {
        public NameNotFoundException() {
            super();
        }

        public NameNotFoundException(String name) {
            super(name);
        }
    }

    public PackageInfo getPackageInfo(String packageName, int flags) throws NameNotFoundException {
        PackageInfo info = new PackageInfo();
        info.packageName = packageName;
        info.applicationInfo.packageName = packageName;
        return info;
    }

    public ApplicationInfo getApplicationInfo(String packageName, int flags) throws NameNotFoundException {
        ApplicationInfo info = new ApplicationInfo();
        info.packageName = packageName;
        return info;
    }

    public PackageInfo getPackageArchiveInfo(String archiveFilePath, int flags) {
        return null;
    }

    public Intent getLaunchIntentForPackage(String packageName) {
        return null;
    }

    public boolean hasSystemFeature(String name) {
        return false;
    }

    public ProviderInfo resolveContentProvider(String name, int flags) {
        return null;
    }

    public List<ResolveInfo> queryIntentActivities(Intent intent, int flags) {
        return Collections.emptyList();
    }

    public List<PackageInfo> getInstalledPackages(int flags) {
        return Collections.emptyList();
    }

    public List<ApplicationInfo> getInstalledApplications(int flags) {
        return Collections.emptyList();
    }

    public int checkPermission(String permName, String pkgName) {
        return PERMISSION_GRANTED;
    }

    public CharSequence getApplicationLabel(ApplicationInfo info) {
        return info != null ? info.packageName : "";
    }

    public android.graphics.drawable.Drawable getApplicationIcon(ApplicationInfo info) {
        return new android.graphics.drawable.ColorDrawable(0);
    }
}
