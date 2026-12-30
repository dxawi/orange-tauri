package android.webkit;

public class WebSettings {
    public static final int LOAD_DEFAULT = -1;
    public static final int LOAD_NORMAL = 0;
    public static final int LOAD_CACHE_ELSE_NETWORK = 1;
    public static final int LOAD_NO_CACHE = 2;
    public static final int LOAD_CACHE_ONLY = 3;
    public static final int MIXED_CONTENT_ALWAYS_ALLOW = 0;
    public static final int MIXED_CONTENT_NEVER_ALLOW = 1;
    public static final int MIXED_CONTENT_COMPATIBILITY_MODE = 2;

    public enum LayoutAlgorithm {NORMAL, SINGLE_COLUMN, NARROW_COLUMNS, TEXT_AUTOSIZING}

    public enum TextSize {SMALLEST, SMALLER, NORMAL, LARGER, LARGEST}

    public enum PluginState {ON, ON_DEMAND, OFF}

    private String userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            + "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
    private boolean javaScriptEnabled;
    private boolean domStorageEnabled;
    private boolean databaseEnabled;

    public void setJavaScriptEnabled(boolean flag) { javaScriptEnabled = flag; }
    public boolean getJavaScriptEnabled() { return javaScriptEnabled; }
    public void setDomStorageEnabled(boolean flag) { domStorageEnabled = flag; }
    public boolean getDomStorageEnabled() { return domStorageEnabled; }
    public void setDatabaseEnabled(boolean flag) { databaseEnabled = flag; }
    public boolean getDatabaseEnabled() { return databaseEnabled; }
    public void setUserAgentString(String ua) { userAgent = ua; }
    public String getUserAgentString() { return userAgent; }
    public void setLoadsImagesAutomatically(boolean flag) {}
    public boolean getLoadsImagesAutomatically() { return true; }
    public void setMixedContentMode(int mode) {}
    public int getMixedContentMode() { return MIXED_CONTENT_ALWAYS_ALLOW; }
    public void setAllowFileAccess(boolean allow) {}
    public void setAllowContentAccess(boolean allow) {}
    public void setAllowFileAccessFromFileURLs(boolean flag) {}
    public void setAllowUniversalAccessFromFileURLs(boolean flag) {}
    public void setCacheMode(int mode) {}
    public void setLoadWithOverviewMode(boolean overview) {}
    public void setUseWideViewPort(boolean use) {}
    public void setSupportZoom(boolean support) {}
    public void setBuiltInZoomControls(boolean enabled) {}
    public void setDisplayZoomControls(boolean enabled) {}
    public void setTextZoom(int textZoom) {}
    public void setDefaultTextEncodingName(String encoding) {}
    public void setMediaPlaybackRequiresUserGesture(boolean require) {}
    public void setJavaScriptCanOpenWindowsAutomatically(boolean flag) {}
    public void setSupportMultipleWindows(boolean support) {}
    public void setGeolocationEnabled(boolean flag) {}
    public void setPluginState(PluginState state) {}
    public void setLayoutAlgorithm(LayoutAlgorithm l) {}
    public void setTextSize(TextSize t) {}
    public void setDefaultFontSize(int size) {}
    public void setMinimumFontSize(int size) {}
    public void setSaveFormData(boolean save) {}
    public void setSavePassword(boolean save) {}
    public void setBlockNetworkImage(boolean flag) {}
    public void setBlockNetworkLoads(boolean flag) {}
}
