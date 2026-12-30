package android.content;

import android.net.Uri;
import android.os.Bundle;
import android.os.Parcelable;

import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

public class Intent {
    public static final String ACTION_MAIN = "android.intent.action.MAIN";
    public static final String ACTION_VIEW = "android.intent.action.VIEW";
    public static final String ACTION_SEND = "android.intent.action.SEND";
    public static final String ACTION_DIAL = "android.intent.action.DIAL";
    public static final String ACTION_CALL = "android.intent.action.CALL";
    public static final String ACTION_EDIT = "android.intent.action.EDIT";
    public static final String ACTION_GET_CONTENT = "android.intent.action.GET_CONTENT";
    public static final String ACTION_OPEN_DOCUMENT = "android.intent.action.OPEN_DOCUMENT";
    public static final String ACTION_INSTALL_PACKAGE = "android.intent.action.INSTALL_PACKAGE";
    public static final String CATEGORY_DEFAULT = "android.intent.category.DEFAULT";
    public static final String CATEGORY_BROWSABLE = "android.intent.category.BROWSABLE";
    public static final String CATEGORY_LAUNCHER = "android.intent.category.LAUNCHER";
    public static final String EXTRA_TEXT = "android.intent.extra.TEXT";
    public static final String EXTRA_SUBJECT = "android.intent.extra.SUBJECT";
    public static final String EXTRA_STREAM = "android.intent.extra.STREAM";
    public static final int FLAG_ACTIVITY_NEW_TASK = 0x10000000;
    public static final int FLAG_ACTIVITY_CLEAR_TOP = 0x04000000;
    public static final int FLAG_ACTIVITY_SINGLE_TOP = 0x20000000;
    public static final int FLAG_GRANT_READ_URI_PERMISSION = 0x00000001;
    public static final int FLAG_GRANT_WRITE_URI_PERMISSION = 0x00000002;

    private String action;
    private Uri data;
    private String type;
    private String pkg;
    private ComponentName component;
    private int flags;
    private final Map<String, Object> extras = new HashMap<>();
    private final Set<String> categories = new HashSet<>();

    public Intent() {
    }

    public Intent(String action) {
        this.action = action;
    }

    public Intent(String action, Uri uri) {
        this.action = action;
        this.data = uri;
    }

    public Intent(Context context, Class<?> cls) {
        this.component = new ComponentName(context, cls);
    }

    public Intent(Intent o) {
        if (o != null) {
            action = o.action;
            data = o.data;
            type = o.type;
            pkg = o.pkg;
            component = o.component;
            flags = o.flags;
            extras.putAll(o.extras);
            categories.addAll(o.categories);
        }
    }

    public Intent setAction(String action) { this.action = action; return this; }
    public String getAction() { return action; }
    public Intent setData(Uri data) { this.data = data; this.type = null; return this; }
    public Uri getData() { return data; }
    public String getDataString() { return data == null ? null : data.toString(); }
    public Intent setType(String type) { this.type = type; this.data = null; return this; }
    public String getType() { return type; }
    public Intent setDataAndType(Uri data, String type) { this.data = data; this.type = type; return this; }
    public Intent addFlags(int flags) { this.flags |= flags; return this; }
    public Intent setFlags(int flags) { this.flags = flags; return this; }
    public int getFlags() { return flags; }
    public Intent setPackage(String pkg) { this.pkg = pkg; return this; }
    public String getPackage() { return pkg; }
    public Intent setComponent(ComponentName component) { this.component = component; return this; }
    public ComponentName getComponent() { return component; }
    public Intent setClassName(String pkg, String cls) { this.component = new ComponentName(pkg, cls); return this; }
    public Intent setClassName(Context context, String cls) { this.component = new ComponentName(context, cls); return this; }
    public Intent setClass(Context context, Class<?> cls) { this.component = new ComponentName(context, cls); return this; }
    public Intent addCategory(String category) { categories.add(category); return this; }
    public Set<String> getCategories() { return categories; }
    public boolean hasCategory(String category) { return categories.contains(category); }

    public Intent putExtra(String name, String value) { extras.put(name, value); return this; }
    public Intent putExtra(String name, int value) { extras.put(name, value); return this; }
    public Intent putExtra(String name, long value) { extras.put(name, value); return this; }
    public Intent putExtra(String name, boolean value) { extras.put(name, value); return this; }
    public Intent putExtra(String name, float value) { extras.put(name, value); return this; }
    public Intent putExtra(String name, double value) { extras.put(name, value); return this; }
    public Intent putExtra(String name, CharSequence value) { extras.put(name, value); return this; }
    public Intent putExtra(String name, Parcelable value) { extras.put(name, value); return this; }
    public Intent putExtra(String name, java.io.Serializable value) { extras.put(name, value); return this; }
    public Intent putExtras(Bundle extras) { return this; }
    public boolean hasExtra(String name) { return extras.containsKey(name); }
    public Intent removeExtra(String name) { extras.remove(name); return this; }

    public String getStringExtra(String name) {
        Object v = extras.get(name);
        return v == null ? null : String.valueOf(v);
    }

    public int getIntExtra(String name, int def) {
        Object v = extras.get(name);
        return v instanceof Number ? ((Number) v).intValue() : def;
    }

    public long getLongExtra(String name, long def) {
        Object v = extras.get(name);
        return v instanceof Number ? ((Number) v).longValue() : def;
    }

    public boolean getBooleanExtra(String name, boolean def) {
        Object v = extras.get(name);
        return v instanceof Boolean ? (Boolean) v : def;
    }

    @SuppressWarnings("unchecked")
    public <T extends Parcelable> T getParcelableExtra(String name) {
        return (T) extras.get(name);
    }

    public Bundle getExtras() {
        Bundle bundle = new Bundle();
        for (Map.Entry<String, Object> e : extras.entrySet()) {
            if (e.getValue() instanceof String) bundle.putString(e.getKey(), (String) e.getValue());
        }
        return bundle;
    }
}
