package android.content.pm;

public class ProviderInfo extends PackageItemInfo {
    public String authority;
    public boolean grantUriPermissions;
    public boolean exported;
    public boolean multiprocess;
    public int initOrder;
}
