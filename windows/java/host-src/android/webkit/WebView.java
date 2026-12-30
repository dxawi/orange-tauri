package android.webkit;

import android.content.Context;
import android.util.AttributeSet;
import android.view.ViewGroup;

import java.util.Map;

/**
 * 安卓 WebView 桩：桌面宿主没有 Web 引擎，loadUrl/evaluateJavascript 都是空操作。
 * 靠 WebView 嗅探/过验证的爬虫在电脑版上跑不了，这是已知限制；
 * evaluateJavascript 回调回 null，避免爬虫一直等回调卡死。
 */
public class WebView extends ViewGroup {
    private final WebSettings settings = new WebSettings();
    private WebViewClient client;
    private WebChromeClient chromeClient;
    private String url;

    public WebView(Context context) {
        super(context);
    }

    public WebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    public WebView(Context context, AttributeSet attrs, int defStyleAttr) {
        super(context, attrs, defStyleAttr);
    }

    public WebSettings getSettings() {
        return settings;
    }

    public void setWebViewClient(WebViewClient client) {
        this.client = client;
    }

    public WebViewClient getWebViewClient() {
        return client;
    }

    public void setWebChromeClient(WebChromeClient client) {
        this.chromeClient = client;
    }

    public WebChromeClient getWebChromeClient() {
        return chromeClient;
    }

    public void loadUrl(String url) {
        this.url = url;
        System.err.println("[WebView] loadUrl ignored on desktop: " + url);
    }

    public void loadUrl(String url, Map<String, String> additionalHttpHeaders) {
        loadUrl(url);
    }

    public void loadData(String data, String mimeType, String encoding) {
    }

    public void loadDataWithBaseURL(String baseUrl, String data, String mimeType,
                                    String encoding, String historyUrl) {
        this.url = baseUrl;
    }

    public void evaluateJavascript(String script, ValueCallback<String> resultCallback) {
        if (resultCallback != null) resultCallback.onReceiveValue(null);
    }

    public void addJavascriptInterface(Object object, String name) {
    }

    public void removeJavascriptInterface(String name) {
    }

    public void setDownloadListener(DownloadListener listener) {
    }

    public String getUrl() {
        return url;
    }

    public String getTitle() {
        return null;
    }

    public void reload() {
    }

    public void stopLoading() {
    }

    public boolean canGoBack() {
        return false;
    }

    public void goBack() {
    }

    public boolean canGoForward() {
        return false;
    }

    public void goForward() {
    }

    public void clearCache(boolean includeDiskFiles) {
    }

    public void clearHistory() {
    }

    public void onResume() {
    }

    public void onPause() {
    }

    public void resumeTimers() {
    }

    public void pauseTimers() {
    }

    public void destroy() {
    }

    public static void setWebContentsDebuggingEnabled(boolean enabled) {
    }
}
