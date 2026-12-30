package android.widget;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.text.TextUtils;
import android.util.AttributeSet;
import android.view.View;

public class TextView extends View {
    private CharSequence text = "";
    private CharSequence hint = "";
    private float textSize = 14f;
    private int textColor = 0xFF000000;
    private int hintTextColor = 0xFF888888;
    private int gravity;
    private Typeface typeface;
    private int maxLines = Integer.MAX_VALUE;
    private int minLines;
    private int width;
    private int minWidth;
    private int minHeight;
    private boolean singleLine;
    private boolean allCaps;
    private TextUtils.TruncateAt ellipsize;

    public TextView(Context context) {
        super(context);
    }

    public TextView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    public TextView(Context context, AttributeSet attrs, int defStyleAttr) {
        super(context, attrs, defStyleAttr);
    }

    public void setText(CharSequence text) {
        this.text = text == null ? "" : text;
    }

    public void setText(int resid) {
        this.text = "";
    }

    public void setText(CharSequence text, BufferType type) {
        setText(text);
    }

    public CharSequence getText() {
        return text;
    }

    public void append(CharSequence text) {
        this.text = String.valueOf(this.text) + text;
    }

    public int length() {
        return text == null ? 0 : text.length();
    }

    public void setHint(CharSequence hint) { this.hint = hint; }
    public void setHint(int resid) { this.hint = ""; }
    public CharSequence getHint() { return hint; }
    public void setTextSize(float size) { textSize = size; }
    public void setTextSize(int unit, float size) { textSize = size; }
    public float getTextSize() { return textSize; }
    public void setTextColor(int color) { textColor = color; }
    public void setTextColor(ColorStateList colors) {
        if (colors != null) textColor = colors.getDefaultColor();
    }
    public int getCurrentTextColor() { return textColor; }
    public ColorStateList getTextColors() { return ColorStateList.valueOf(textColor); }
    public void setHintTextColor(int color) { hintTextColor = color; }
    public void setHintTextColor(ColorStateList colors) {
        if (colors != null) hintTextColor = colors.getDefaultColor();
    }
    public void setGravity(int gravity) { this.gravity = gravity; }
    public int getGravity() { return gravity; }
    public void setTypeface(Typeface tf) { typeface = tf; }
    public void setTypeface(Typeface tf, int style) { typeface = tf; }
    public Typeface getTypeface() { return typeface; }
    public void setMaxLines(int maxLines) { this.maxLines = maxLines; }
    public int getMaxLines() { return maxLines; }
    public void setMinLines(int minLines) { this.minLines = minLines; }
    public void setLines(int lines) { maxLines = lines; minLines = lines; }
    public void setSingleLine() { singleLine = true; }
    public void setSingleLine(boolean singleLine) { this.singleLine = singleLine; }
    public void setAllCaps(boolean allCaps) { this.allCaps = allCaps; }
    public void setEllipsize(TextUtils.TruncateAt where) { ellipsize = where; }
    public TextUtils.TruncateAt getEllipsize() { return ellipsize; }
    public void setWidth(int pixels) { width = pixels; }
    public void setMaxWidth(int maxPixels) {}
    public void setHeight(int pixels) {}
    public void setMinHeight(int minHeight) { this.minHeight = minHeight; super.setMinimumHeight(minHeight); }
    public void setMinWidth(int minWidth) { this.minWidth = minWidth; super.setMinimumWidth(minWidth); }
    public void setLineSpacing(float add, float mult) {}
    public void setIncludeFontPadding(boolean includepad) {}
    public void setTextIsSelectable(boolean selectable) {}
    public void setMovementMethod(Object movement) {}
    public void setAutoLinkMask(int mask) {}
    public void setLinksClickable(boolean whether) {}

    public enum BufferType {NORMAL, SPANNABLE, EDITABLE}
}
