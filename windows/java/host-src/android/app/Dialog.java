package android.app;

import android.content.Context;
import android.content.DialogInterface;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.widget.Button;

/** 安卓 Dialog 桩：桌面版不弹窗，show/dismiss 只记状态与日志。 */
public class Dialog implements DialogInterface {
    private final Context context;
    private final Window window;
    private boolean showing;
    private OnCancelListener cancelListener;
    private OnDismissListener dismissListener;
    private OnShowListener showListener;

    public Dialog(Context context) {
        this.context = context;
        this.window = new Window(context);
    }

    public Dialog(Context context, int themeResId) {
        this(context);
    }

    protected Dialog(Context context, boolean cancelable, OnCancelListener cancelListener) {
        this(context);
        this.cancelListener = cancelListener;
    }

    public Context getContext() {
        return context;
    }

    public Window getWindow() {
        return window;
    }

    public void show() {
        showing = true;
        if (showListener != null) showListener.onShow(this);
    }

    public void dismiss() {
        if (!showing) return;
        showing = false;
        if (dismissListener != null) dismissListener.onDismiss(this);
    }

    public void cancel() {
        dismiss();
        if (cancelListener != null) cancelListener.onCancel(this);
    }

    public boolean isShowing() {
        return showing;
    }

    public void setCancelable(boolean flag) {
    }

    public void setCanceledOnTouchOutside(boolean cancel) {
    }

    public void setContentView(View view) {
        window.setContentView(view);
    }

    public void setContentView(int layoutResID) {
    }

    public void setContentView(View view, android.view.ViewGroup.LayoutParams params) {
        window.setContentView(view);
    }

    public void setTitle(CharSequence title) {
    }

    public void setTitle(int titleId) {
    }

    public void setOnCancelListener(OnCancelListener listener) {
        cancelListener = listener;
    }

    public void setOnDismissListener(OnDismissListener listener) {
        dismissListener = listener;
    }

    public void setOnShowListener(OnShowListener listener) {
        showListener = listener;
    }

    public void setOnKeyListener(OnKeyListener onKeyListener) {
    }

    @SuppressWarnings("unchecked")
    public <T extends View> T findViewById(int id) {
        return null;
    }

    protected void onCreate(Bundle savedInstanceState) {
    }

    protected void onStart() {
    }

    protected void onStop() {
    }

    public Button getButton(int whichButton) {
        return new Button(context);
    }
}
