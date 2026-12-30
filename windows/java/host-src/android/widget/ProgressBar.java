package android.widget;

import android.content.Context;
import android.content.res.ColorStateList;
import android.util.AttributeSet;
import android.view.View;

public class ProgressBar extends View {
    private int progress;
    private int max = 100;
    private boolean indeterminate;

    public ProgressBar(Context context) {
        super(context);
    }

    public ProgressBar(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    public ProgressBar(Context context, AttributeSet attrs, int defStyleAttr) {
        super(context, attrs, defStyleAttr);
    }

    public void setProgress(int progress) { this.progress = progress; }
    public int getProgress() { return progress; }
    public void setMax(int max) { this.max = max; }
    public int getMax() { return max; }
    public void setIndeterminate(boolean indeterminate) { this.indeterminate = indeterminate; }
    public boolean isIndeterminate() { return indeterminate; }
    public void setProgressTintList(ColorStateList tint) {}
    public void setProgressBackgroundTintList(ColorStateList tint) {}
    public void setIndeterminateTintList(ColorStateList tint) {}
    public void setSecondaryProgress(int secondaryProgress) {}
}
