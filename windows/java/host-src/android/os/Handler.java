package android.os;

import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * 安卓 Handler 桩：post 的 Runnable 在后台线程池执行（桌面版没有主线程消息循环）。
 * 爬虫靠 Handler 做延时/切线程的逻辑能跑，UI 更新类 Runnable 是空桩无副作用。
 */
public class Handler {

    private static final ScheduledExecutorService POOL =
            Executors.newScheduledThreadPool(4, r -> {
                Thread t = new Thread(r, "orange-handler");
                t.setDaemon(true);
                return t;
            });

    public Handler() {
    }

    public Handler(Looper looper) {
    }

    public Handler(Callback callback) {
    }

    public Handler(Looper looper, Callback callback) {
    }

    public interface Callback {
        boolean handleMessage(Message msg);
    }

    public void handleMessage(Message msg) {
    }

    public boolean post(Runnable r) {
        if (r != null) POOL.execute(r);
        return true;
    }

    public boolean postDelayed(Runnable r, long delayMillis) {
        if (r != null) POOL.schedule(r, Math.max(0, delayMillis), TimeUnit.MILLISECONDS);
        return true;
    }

    public boolean postAtTime(Runnable r, long uptimeMillis) {
        return postDelayed(r, uptimeMillis - SystemClock.uptimeMillis());
    }

    public void removeCallbacks(Runnable r) {
    }

    public void removeCallbacksAndMessages(Object token) {
    }

    public Message obtainMessage() {
        return Message.obtain(this);
    }

    public Message obtainMessage(int what) {
        return Message.obtain(this, what);
    }

    public Message obtainMessage(int what, Object obj) {
        return Message.obtain(this, what, obj);
    }

    public boolean sendMessage(Message msg) {
        POOL.execute(() -> handleMessage(msg));
        return true;
    }

    public boolean sendEmptyMessage(int what) {
        return sendMessage(obtainMessage(what));
    }

    public boolean sendEmptyMessageDelayed(int what, long delayMillis) {
        POOL.schedule(() -> handleMessage(obtainMessage(what)),
                Math.max(0, delayMillis), TimeUnit.MILLISECONDS);
        return true;
    }

    public void removeMessages(int what) {
    }

    public Looper getLooper() {
        return Looper.getMainLooper();
    }
}
