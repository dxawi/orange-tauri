package android.util;

public class DisplayMetrics {
    public static final int DENSITY_DEFAULT = 160;
    public int widthPixels = 1920;
    public int heightPixels = 1080;
    public float density = 2.0f;
    public float scaledDensity = 2.0f;
    public float xdpi = 320f;
    public float ydpi = 320f;
    public int densityDpi = 320;

    public void setToDefaults() {
    }

    public void setTo(DisplayMetrics o) {
        widthPixels = o.widthPixels;
        heightPixels = o.heightPixels;
        density = o.density;
        scaledDensity = o.scaledDensity;
        xdpi = o.xdpi;
        ydpi = o.ydpi;
        densityDpi = o.densityDpi;
    }
}
