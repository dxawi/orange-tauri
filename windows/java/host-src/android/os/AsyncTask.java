package android.os;

import java.util.concurrent.Executor;
import java.util.concurrent.Executors;

/** 安卓 AsyncTask 桩：后台线程跑 doInBackground，回调在同一线程（桌面版无 UI 线程）。 */
public abstract class AsyncTask<Params, Progress, Result> {

    public enum Status {PENDING, RUNNING, FINISHED}

    private static final Executor POOL = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "orange-asynctask");
        t.setDaemon(true);
        return t;
    });

    private volatile Status status = Status.PENDING;
    private volatile boolean cancelled;

    protected void onPreExecute() {
    }

    protected abstract Result doInBackground(Params... params);

    protected void onProgressUpdate(Progress... values) {
    }

    protected void onPostExecute(Result result) {
    }

    protected void onCancelled(Result result) {
    }

    protected void onCancelled() {
    }

    protected final void publishProgress(Progress... values) {
        onProgressUpdate(values);
    }

    public final Status getStatus() {
        return status;
    }

    public final boolean isCancelled() {
        return cancelled;
    }

    public final boolean cancel(boolean mayInterruptIfRunning) {
        cancelled = true;
        return true;
    }

    @SafeVarargs
    public final AsyncTask<Params, Progress, Result> execute(Params... params) {
        return executeOnExecutor(POOL, params);
    }

    @SafeVarargs
    public final AsyncTask<Params, Progress, Result> executeOnExecutor(Executor exec, Params... params) {
        status = Status.RUNNING;
        exec.execute(() -> {
            try {
                onPreExecute();
                Result result = doInBackground(params);
                status = Status.FINISHED;
                if (cancelled) onCancelled(result);
                else onPostExecute(result);
            } catch (Throwable e) {
                status = Status.FINISHED;
                System.err.println("[AsyncTask] " + e);
            }
        });
        return this;
    }
}
