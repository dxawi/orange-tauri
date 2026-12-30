package android.widget;

import android.content.Context;
import android.util.AttributeSet;
import android.view.View;
import android.view.ViewGroup;

public class HorizontalScrollView extends ViewGroup {
    public HorizontalScrollView(Context context) {
        super(context);
    }

    public HorizontalScrollView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    public HorizontalScrollView(Context context, AttributeSet attrs, int defStyleAttr) {
        super(context, attrs, defStyleAttr);
    }

    @Override
    public void addView(View child) {
        super.addView(child);
    }

    @Override
    public void scrollTo(int x, int y) {
    }

    public void smoothScrollTo(int x, int y) {
    }

    public void smoothScrollBy(int dx, int dy) {
    }

    public boolean fullScroll(int direction) {
        return false;
    }

    public void setFillViewport(boolean fillViewport) {
    }
}
