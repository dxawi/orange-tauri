package android.app;

import android.content.Context;

public class ProgressDialog extends AlertDialog {
    public static final int STYLE_SPINNER = 0;
    public static final int STYLE_HORIZONTAL = 1;

    private int progress;
    private int max = 100;
    private int progressStyle = STYLE_SPINNER;
    private boolean indeterminate;

    public ProgressDialog(Context context) {
        super(context);
    }

    public ProgressDialog(Context context, int theme) {
        super(context, theme);
    }

    public static ProgressDialog show(Context context, CharSequence title, CharSequence message) {
        ProgressDialog dialog = new ProgressDialog(context);
        dialog.show();
        return dialog;
    }

    public static ProgressDialog show(Context context, CharSequence title, CharSequence message,
                                      boolean indeterminate) {
        return show(context, title, message);
    }

    public static ProgressDialog show(Context context, CharSequence title, CharSequence message,
                                      boolean indeterminate, boolean cancelable) {
        return show(context, title, message);
    }

    public void setProgressStyle(int style) { progressStyle = style; }
    public void setProgress(int value) { progress = value; }
    public int getProgress() { return progress; }
    public void setMax(int max) { this.max = max; }
    public int getMax() { return max; }
    public void setIndeterminate(boolean indeterminate) { this.indeterminate = indeterminate; }
    public boolean isIndeterminate() { return indeterminate; }
    public void setMessage(CharSequence message) {}
    public void setSecondaryProgress(int secondaryProgress) {}
}
