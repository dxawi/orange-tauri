package android.view;

import android.content.Context;
import android.util.AttributeSet;

import java.util.ArrayList;
import java.util.List;

public class ViewGroup extends View implements ViewParent {
    public static final int FOCUS_BLOCK_DESCENDANTS = 0x60000;
    public static final int FOCUS_BEFORE_DESCENDANTS = 0x20000;
    public static final int FOCUS_AFTER_DESCENDANTS = 0x40000;

    private final List<View> children = new ArrayList<>();

    public ViewGroup(Context context) {
        super(context);
    }

    public ViewGroup(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    public ViewGroup(Context context, AttributeSet attrs, int defStyleAttr) {
        super(context, attrs, defStyleAttr);
    }

    public void addView(View child) {
        if (child != null) children.add(child);
    }

    public void addView(View child, int index) {
        if (child != null) children.add(Math.max(0, Math.min(index, children.size())), child);
    }

    public void addView(View child, LayoutParams params) {
        if (child != null) {
            child.setLayoutParams(params);
            children.add(child);
        }
    }

    public void addView(View child, int width, int height) {
        addView(child, new LayoutParams(width, height));
    }

    public void removeView(View view) {
        children.remove(view);
    }

    public void removeViewAt(int index) {
        if (index >= 0 && index < children.size()) children.remove(index);
    }

    public void removeAllViews() {
        children.clear();
    }

    public int getChildCount() {
        return children.size();
    }

    public View getChildAt(int index) {
        return index >= 0 && index < children.size() ? children.get(index) : null;
    }

    public int indexOfChild(View child) {
        return children.indexOf(child);
    }

    @Override
    public View findViewWithTag(Object tag) {
        View self = super.findViewWithTag(tag);
        if (self != null) return self;
        for (View child : children) {
            View found = child.findViewWithTag(tag);
            if (found != null) return found;
        }
        return null;
    }

    public void setDescendantFocusability(int focusability) {
    }

    public int getDescendantFocusability() {
        return FOCUS_BEFORE_DESCENDANTS;
    }

    public void requestLayout() {
    }

    public boolean isLayoutRequested() {
        return false;
    }

    public void invalidateChild(View child, android.graphics.Rect r) {
    }

    public ViewParent getParent() {
        return null;
    }

    public static class LayoutParams {
        public static final int MATCH_PARENT = -1;
        public static final int FILL_PARENT = -1;
        public static final int WRAP_CONTENT = -2;

        public int width;
        public int height;

        public LayoutParams(int width, int height) {
            this.width = width;
            this.height = height;
        }

        public LayoutParams(Context c, AttributeSet attrs) {
            this.width = WRAP_CONTENT;
            this.height = WRAP_CONTENT;
        }

        public LayoutParams(LayoutParams source) {
            this.width = source.width;
            this.height = source.height;
        }
    }

    public static class MarginLayoutParams extends LayoutParams {
        public int leftMargin;
        public int topMargin;
        public int rightMargin;
        public int bottomMargin;
        public int startMargin;
        public int endMargin;

        public MarginLayoutParams(int width, int height) {
            super(width, height);
        }

        public MarginLayoutParams(Context c, AttributeSet attrs) {
            super(c, attrs);
        }

        public MarginLayoutParams(LayoutParams source) {
            super(source);
        }

        public MarginLayoutParams(MarginLayoutParams source) {
            super(source);
            leftMargin = source.leftMargin;
            topMargin = source.topMargin;
            rightMargin = source.rightMargin;
            bottomMargin = source.bottomMargin;
        }

        public void setMargins(int left, int top, int right, int bottom) {
            leftMargin = left;
            topMargin = top;
            rightMargin = right;
            bottomMargin = bottom;
        }
    }
}
