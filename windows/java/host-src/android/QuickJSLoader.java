package android;

/**
 * QuickJSLoader 占位桩：部分 jar 引用了宿主提供的该类（JS 引擎桥）。
 * 桌面宿主没有对应引擎，这里只保证 class 能加载；
 * 真正调用它跑 JS 的爬虫会失败，属已知限制。
 */
public class QuickJSLoader {

    public interface Console {
        void log(String message);
    }
}
