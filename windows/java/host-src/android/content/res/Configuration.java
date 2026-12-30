package android.content.res;

import java.util.Locale;

public class Configuration {
    public static final int ORIENTATION_UNDEFINED = 0;
    public static final int ORIENTATION_PORTRAIT = 1;
    public static final int ORIENTATION_LANDSCAPE = 2;
    public static final int UI_MODE_TYPE_NORMAL = 1;
    public static final int UI_MODE_TYPE_TELEVISION = 4;
    public static final int UI_MODE_NIGHT_UNDEFINED = 0;
    public static final int UI_MODE_NIGHT_NO = 0x10;
    public static final int UI_MODE_NIGHT_YES = 0x20;
    public static final int UI_MODE_NIGHT_MASK = 0x30;
    public static final int UI_MODE_TYPE_MASK = 0x0f;

    public float fontScale = 1.0f;
    public int orientation = ORIENTATION_LANDSCAPE;
    public int uiMode = UI_MODE_TYPE_NORMAL | UI_MODE_NIGHT_NO;
    public Locale locale = Locale.getDefault();
    public int screenWidthDp = 960;
    public int screenHeightDp = 540;
    public int smallestScreenWidthDp = 540;
    public int densityDpi = 320;
    public int keyboard = 1;
    public int touchscreen = 3;

    public Locale getLocales() {
        return locale;
    }
}
