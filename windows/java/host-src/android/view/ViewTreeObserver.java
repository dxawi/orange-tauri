package android.view;

public class ViewTreeObserver {
    public interface OnGlobalLayoutListener {
        void onGlobalLayout();
    }

    public interface OnPreDrawListener {
        boolean onPreDraw();
    }

    public interface OnScrollChangedListener {
        void onScrollChanged();
    }

    public void addOnGlobalLayoutListener(OnGlobalLayoutListener listener) {
    }

    public void removeOnGlobalLayoutListener(OnGlobalLayoutListener listener) {
    }

    public void removeGlobalOnLayoutListener(OnGlobalLayoutListener listener) {
    }

    public void addOnPreDrawListener(OnPreDrawListener listener) {
    }

    public void removeOnPreDrawListener(OnPreDrawListener listener) {
    }

    public void addOnScrollChangedListener(OnScrollChangedListener listener) {
    }

    public boolean isAlive() {
        return true;
    }
}
