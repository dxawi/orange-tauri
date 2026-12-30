package android.content.pm;

import android.content.res.XmlResourceParser;
import android.os.Bundle;

public class PackageItemInfo {
    public String name;
    public String packageName;
    public int labelRes;
    public CharSequence nonLocalizedLabel;
    public int icon;
    public Bundle metaData;

    public CharSequence loadLabel(PackageManager pm) {
        return nonLocalizedLabel != null ? nonLocalizedLabel : name;
    }

    public XmlResourceParser loadXmlMetaData(PackageManager pm, String name) {
        return null;
    }
}
