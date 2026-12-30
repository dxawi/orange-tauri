package android.content.pm;

public class ActivityInfo extends PackageItemInfo {
    public ApplicationInfo applicationInfo = new ApplicationInfo();
    public boolean exported;
    public int screenOrientation = -1;
    public int configChanges;
}
