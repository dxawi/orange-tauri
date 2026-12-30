package android.view;

import android.content.Context;
import android.graphics.drawable.Drawable;

public class Window {
    public static final int FEATURE_NO_TITLE = 1;
    public static final int FEATURE_PROGRESS = 2;

    private final Context context;
    private final WindowManager.LayoutParams attributes = new WindowManager.LayoutParams();
    private View decorView;

    public Window(Context context) {
        this.context = context;
    }

    public Context getContext() {
        return context;
    }

    public View getDecorView() {
        if (decorView == null) decorView = new View(context);
        return decorView;
    }

    public void setContentView(View view) {
        decorView = view;
    }

    public void setContentView(int layoutResID) {
    }

    public WindowManager.LayoutParams getAttributes() {
        return attributes;
    }

    public void setAttributes(WindowManager.LayoutParams params) {
        if (params != null) {
            attributes.width = params.width;
            attributes.height = params.height;
            attributes.flags = params.flags;
            attributes.dimAmount = params.dimAmount;
            attributes.gravity = params.gravity;
            attributes.alpha = params.alpha;
            attributes.x = params.x;
            attributes.y = params.y;
        }
    }

    public void addFlags(int flags) {
        attributes.flags |= flags;
    }

    public void setFlags(int flags, int mask) {
        attributes.flags = (attributes.flags & ~mask) | (flags & mask);
    }

    public void clearFlags(int flags) {
        attributes.flags &= ~flags;
    }

    public void setLayout(int width, int height) {
        attributes.width = width;
        attributes.height = height;
    }

    public void setGravity(int gravity) {
        attributes.gravity = gravity;
    }

    public void setDimAmount(float amount) {
        attributes.dimAmount = amount;
    }

    public void setBackgroundDrawable(Drawable drawable) {
    }

    public void setBackgroundDrawableResource(int resId) {
    }

    public void setWindowAnimations(int resId) {
        attributes.windowAnimations = resId;
    }

    public void setSoftInputMode(int mode) {
        attributes.softInputMode = mode;
    }

    public boolean requestFeature(int featureId) {
        return true;
    }

    public void setTitle(CharSequence title) {
    }

    public WindowManager getWindowManager() {
        return null;
    }
}
