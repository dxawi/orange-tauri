package android.widget;

import android.content.Context;
import android.view.View;

/** 安卓 Toast 桩：桌面版只记日志。 */
public class Toast {
    public static final int LENGTH_SHORT = 0;
    public static final int LENGTH_LONG = 1;

    private CharSequence text;
    private int duration;

    public Toast(Context context) {
    }

    public static Toast makeText(Context context, CharSequence text, int duration) {
        Toast toast = new Toast(context);
        toast.text = text;
        toast.duration = duration;
        return toast;
    }

    public static Toast makeText(Context context, int resId, int duration) {
        return makeText(context, "", duration);
    }

    public void show() {
        if (text != null && text.length() > 0) {
            System.err.println("[Toast] " + text);
        }
    }

    public void cancel() {
    }

    public void setText(CharSequence s) {
        text = s;
    }

    public void setText(int resId) {
    }

    public void setDuration(int duration) {
        this.duration = duration;
    }

    public int getDuration() {
        return duration;
    }

    public void setGravity(int gravity, int xOffset, int yOffset) {
    }

    public void setView(View view) {
    }

    public View getView() {
        return null;
    }
}
