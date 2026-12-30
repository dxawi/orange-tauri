package android.graphics.drawable;

import android.graphics.Canvas;
import android.graphics.Rect;

public class Drawable {
    private Rect bounds = new Rect();
    private int alpha = 255;

    public void draw(Canvas canvas) {
    }

    public void setBounds(int left, int top, int right, int bottom) {
        bounds.set(left, top, right, bottom);
    }

    public void setBounds(Rect bounds) {
        this.bounds = bounds != null ? new Rect(bounds) : new Rect();
    }

    public Rect getBounds() {
        return bounds;
    }

    public void setAlpha(int alpha) {
        this.alpha = alpha;
    }

    public int getAlpha() {
        return alpha;
    }

    public int getIntrinsicWidth() {
        return -1;
    }

    public int getIntrinsicHeight() {
        return -1;
    }

    public int getMinimumWidth() {
        return Math.max(0, getIntrinsicWidth());
    }

    public int getMinimumHeight() {
        return Math.max(0, getIntrinsicHeight());
    }

    public ConstantState getConstantState() {
        return new ConstantState() {
            @Override
            public Drawable newDrawable() {
                return new Drawable();
            }
        };
    }

    public Drawable mutate() {
        return this;
    }

    public boolean setState(int[] stateSet) {
        return false;
    }

    public int[] getState() {
        return new int[0];
    }

    public void setColorFilter(int color, android.graphics.PorterDuff.Mode mode) {
    }

    public static abstract class ConstantState {
        public abstract Drawable newDrawable();

        public Drawable newDrawable(android.content.res.Resources res) {
            return newDrawable();
        }

        public int getChangingConfigurations() {
            return 0;
        }
    }
}
