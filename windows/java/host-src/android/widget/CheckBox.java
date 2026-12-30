package android.widget;

import android.content.Context;
import android.util.AttributeSet;

public class CheckBox extends Button {
    private boolean checked;

    public CheckBox(Context context) {
        super(context);
    }

    public CheckBox(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    public boolean isChecked() { return checked; }
    public void setChecked(boolean checked) { this.checked = checked; }
    public void toggle() { checked = !checked; }
}
