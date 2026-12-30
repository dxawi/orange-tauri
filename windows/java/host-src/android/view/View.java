package android.view;

import android.content.Context;
import android.content.res.Resources;
import android.graphics.drawable.Drawable;
import android.os.Handler;
import android.os.Looper;
import android.util.AttributeSet;

/**
 * 安卓 View 桩：桌面版无 UI 树，只保存属性让爬虫的 UI 代码不崩。
 * post 的 Runnable 真执行（爬虫常用它切线程做后续逻辑）。
 */
public class View {
    public static final int VISIBLE = 0;
    public static final int INVISIBLE = 4;
    public static final int GONE = 8;
    public static final int NO_ID = -1;

    public interface OnClickListener {
        void onClick(View v);
    }

    public interface OnLongClickListener {
        boolean onLongClick(View v);
    }

    public interface OnFocusChangeListener {
        void onFocusChange(View v, boolean hasFocus);
    }

    public interface OnKeyListener {
        boolean onKey(View v, int keyCode, KeyEvent event);
    }

    public interface OnTouchListener {
        boolean onTouch(View v, MotionEvent event);
    }

    private final Context context;
    private int id = NO_ID;
    private Object tag;
    private int visibility = VISIBLE;
    private Drawable background;
    private ViewGroup.LayoutParams layoutParams;
    private OnClickListener clickListener;
    private OnLongClickListener longClickListener;
    private OnFocusChangeListener focusChangeListener;
    private OnKeyListener keyListener;
    private OnTouchListener touchListener;
    private int paddingLeft, paddingTop, paddingRight, paddingBottom;
    private boolean clickable;
    private boolean focusable;
    private boolean focusableInTouchMode;
    private boolean enabled = true;
    private boolean selected;
    private float alpha = 1f;
    private float elevation;
    private int minimumWidth;
    private int minimumHeight;
    private ViewTreeObserver treeObserver;

    public View(Context context) {
        this.context = context;
    }

    public View(Context context, AttributeSet attrs) {
        this.context = context;
    }

    public View(Context context, AttributeSet attrs, int defStyleAttr) {
        this.context = context;
    }

    public Context getContext() {
        return context;
    }

    public Resources getResources() {
        return context != null ? context.getResources() : new Resources();
    }

    public void setId(int id) { this.id = id; }
    public int getId() { return id; }
    public void setTag(Object tag) { this.tag = tag; }
    public Object getTag() { return tag; }
    public void setTag(int key, Object tag) { this.tag = tag; }
    public Object getTag(int key) { return tag; }

    public View findViewWithTag(Object tag) {
        return tag != null && tag.equals(this.tag) ? this : null;
    }

    @SuppressWarnings("unchecked")
    public <T extends View> T findViewById(int id) {
        return this.id == id ? (T) this : null;
    }

    public View getRootView() { return this; }
    public ViewParent getParent() { return null; }

    public int getVisibility() { return visibility; }
    public void setVisibility(int visibility) { this.visibility = visibility; }
    public boolean isShown() { return visibility == VISIBLE; }

    public void setBackground(Drawable background) { this.background = background; }
    public void setBackgroundDrawable(Drawable background) { this.background = background; }
    public Drawable getBackground() { return background; }
    public void setBackgroundColor(int color) {
        background = new android.graphics.drawable.ColorDrawable(color);
    }
    public void setBackgroundResource(int resid) {}

    public void setLayoutParams(ViewGroup.LayoutParams params) { layoutParams = params; }
    public ViewGroup.LayoutParams getLayoutParams() { return layoutParams; }

    public void setOnClickListener(OnClickListener l) {
        clickListener = l;
        if (l != null) clickable = true;
    }

    public void setOnLongClickListener(OnLongClickListener l) { longClickListener = l; }
    public void setOnFocusChangeListener(OnFocusChangeListener l) { focusChangeListener = l; }
    public void setOnKeyListener(OnKeyListener l) { keyListener = l; }
    public void setOnTouchListener(OnTouchListener l) { touchListener = l; }

    public boolean performClick() {
        if (clickListener != null) {
            clickListener.onClick(this);
            return true;
        }
        return false;
    }

    public boolean performLongClick() {
        return longClickListener != null && longClickListener.onLongClick(this);
    }

    public void setClickable(boolean clickable) { this.clickable = clickable; }
    public boolean isClickable() { return clickable; }
    public void setLongClickable(boolean longClickable) {}
    public void setFocusable(boolean focusable) { this.focusable = focusable; }
    public boolean isFocusable() { return focusable; }
    public void setFocusableInTouchMode(boolean focusableInTouchMode) { this.focusableInTouchMode = focusableInTouchMode; }
    public boolean isFocusableInTouchMode() { return focusableInTouchMode; }
    public boolean requestFocus() { return true; }
    public boolean requestFocus(int direction) { return true; }
    public void clearFocus() {}
    public boolean hasFocus() { return false; }
    public boolean isFocused() { return false; }

    public void setEnabled(boolean enabled) { this.enabled = enabled; }
    public boolean isEnabled() { return enabled; }
    public void setSelected(boolean selected) { this.selected = selected; }
    public boolean isSelected() { return selected; }
    public void setPressed(boolean pressed) {}
    public boolean isPressed() { return false; }

    public void setPadding(int left, int top, int right, int bottom) {
        paddingLeft = left;
        paddingTop = top;
        paddingRight = right;
        paddingBottom = bottom;
    }

    public int getPaddingLeft() { return paddingLeft; }
    public int getPaddingTop() { return paddingTop; }
    public int getPaddingRight() { return paddingRight; }
    public int getPaddingBottom() { return paddingBottom; }

    public int getWidth() { return 0; }
    public int getHeight() { return 0; }
    public int getMeasuredWidth() { return 0; }
    public int getMeasuredHeight() { return 0; }
    public int getLeft() { return 0; }
    public int getTop() { return 0; }
    public int getRight() { return 0; }
    public int getBottom() { return 0; }
    public int getScrollX() { return 0; }
    public int getScrollY() { return 0; }
    public void scrollTo(int x, int y) {}
    public void scrollBy(int x, int y) {}

    public void setMinimumWidth(int minWidth) { minimumWidth = minWidth; }
    public void setMinimumHeight(int minHeight) { minimumHeight = minHeight; }
    public int getMinimumWidth() { return minimumWidth; }
    public int getMinimumHeight() { return minimumHeight; }

    public void setAlpha(float alpha) { this.alpha = alpha; }
    public float getAlpha() { return alpha; }
    public void setElevation(float elevation) { this.elevation = elevation; }
    public float getElevation() { return elevation; }
    public void setTranslationX(float translationX) {}
    public void setTranslationY(float translationY) {}
    public void setScaleX(float scaleX) {}
    public void setScaleY(float scaleY) {}
    public void setRotation(float rotation) {}

    public void setHorizontalScrollBarEnabled(boolean horizontalScrollBarEnabled) {}
    public void setVerticalScrollBarEnabled(boolean verticalScrollBarEnabled) {}
    public void setOverScrollMode(int overScrollMode) {}
    public void setContentDescription(CharSequence contentDescription) {}

    public boolean post(Runnable action) {
        return new Handler(Looper.getMainLooper()).post(action);
    }

    public boolean postDelayed(Runnable action, long delayMillis) {
        return new Handler(Looper.getMainLooper()).postDelayed(action, delayMillis);
    }

    public void removeCallbacks(Runnable action) {}

    public ViewTreeObserver getViewTreeObserver() {
        if (treeObserver == null) treeObserver = new ViewTreeObserver();
        return treeObserver;
    }

    public void requestLayout() {}
    public void invalidate() {}
    public void postInvalidate() {}
    public void measure(int widthMeasureSpec, int heightMeasureSpec) {}
    public void layout(int l, int t, int r, int b) {}
    public void bringToFront() {}
    public Handler getHandler() { return new Handler(Looper.getMainLooper()); }

    public static class MeasureSpec {
        public static final int UNSPECIFIED = 0;
        public static final int EXACTLY = 0x40000000;
        public static final int AT_MOST = 0x80000000;

        public static int makeMeasureSpec(int size, int mode) {
            return size + mode;
        }

        public static int getMode(int measureSpec) {
            return measureSpec & 0xC0000000;
        }

        public static int getSize(int measureSpec) {
            return measureSpec & 0x3FFFFFFF;
        }
    }
}
