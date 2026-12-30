package android.widget;

import android.content.Context;
import android.text.Editable;
import android.text.SpannableStringBuilder;
import android.util.AttributeSet;

public class EditText extends TextView {
    private final SpannableStringBuilder editable = new SpannableStringBuilder();

    public EditText(Context context) {
        super(context);
    }

    public EditText(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    public EditText(Context context, AttributeSet attrs, int defStyleAttr) {
        super(context, attrs, defStyleAttr);
    }

    @Override
    public Editable getText() {
        return editable;
    }

    @Override
    public void setText(CharSequence text) {
        editable.clear();
        if (text != null) editable.append(text);
        super.setText(editable);
    }

    public void setSelection(int index) {
    }

    public void setSelection(int start, int stop) {
    }

    public int getSelectionStart() {
        return 0;
    }

    public int getSelectionEnd() {
        return 0;
    }

    public void setInputType(int type) {
    }

    public int getInputType() {
        return 0;
    }

    public void setImeOptions(int imeOptions) {
    }
}
