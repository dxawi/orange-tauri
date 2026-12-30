package android.content.res;

import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.util.DisplayMetrics;

public class Resources {
    private final DisplayMetrics metrics = new DisplayMetrics();
    private final Configuration configuration = new Configuration();
    private final AssetManager assets = new AssetManager();

    public static Resources getSystem() {
        return new Resources();
    }

    public DisplayMetrics getDisplayMetrics() {
        return metrics;
    }

    public Configuration getConfiguration() {
        return configuration;
    }

    public AssetManager getAssets() {
        return assets;
    }

    public int getIdentifier(String name, String defType, String defPackage) {
        return 0;
    }

    public String getString(int id) {
        return "";
    }

    public String getString(int id, Object... formatArgs) {
        return "";
    }

    public CharSequence getText(int id) {
        return "";
    }

    public int getColor(int id) {
        return 0xFF000000;
    }

    public int getColor(int id, Theme theme) {
        return 0xFF000000;
    }

    public Drawable getDrawable(int id) {
        return new ColorDrawable(0);
    }

    public Drawable getDrawable(int id, Theme theme) {
        return new ColorDrawable(0);
    }

    public float getDimension(int id) {
        return 0f;
    }

    public int getDimensionPixelSize(int id) {
        return 0;
    }

    public boolean getBoolean(int id) {
        return false;
    }

    public int getInteger(int id) {
        return 0;
    }

    public String[] getStringArray(int id) {
        return new String[0];
    }

    public Theme newTheme() {
        return new Theme();
    }

    public static class Theme {
        public void applyStyle(int resId, boolean force) {
        }

        public Resources getResources() {
            return new Resources();
        }
    }

    public static class NotFoundException extends RuntimeException {
        public NotFoundException() {
            super();
        }

        public NotFoundException(String message) {
            super(message);
        }
    }
}
