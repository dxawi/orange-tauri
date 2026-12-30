package android.view;

public interface ViewParent {
    void requestLayout();

    boolean isLayoutRequested();

    void invalidateChild(View child, android.graphics.Rect r);

    ViewParent getParent();
}
