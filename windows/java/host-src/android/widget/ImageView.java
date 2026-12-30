package android.widget;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.drawable.Drawable;
import android.util.AttributeSet;
import android.view.View;

public class ImageView extends View {

    public enum ScaleType {
        MATRIX, FIT_XY, FIT_START, FIT_CENTER, FIT_END, CENTER, CENTER_CROP, CENTER_INSIDE
    }

    private ScaleType scaleType = ScaleType.FIT_CENTER;
    private Drawable drawable;
    private Bitmap bitmap;

    public ImageView(Context context) {
        super(context);
    }

    public ImageView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    public ImageView(Context context, AttributeSet attrs, int defStyleAttr) {
        super(context, attrs, defStyleAttr);
    }

    public void setImageBitmap(Bitmap bm) { bitmap = bm; }
    public void setImageDrawable(Drawable drawable) { this.drawable = drawable; }
    public Drawable getDrawable() { return drawable; }
    public void setImageResource(int resId) {}
    public void setScaleType(ScaleType scaleType) { this.scaleType = scaleType; }
    public ScaleType getScaleType() { return scaleType; }
    public void setAdjustViewBounds(boolean adjustViewBounds) {}
    public void setMaxWidth(int maxWidth) {}
    public void setMaxHeight(int maxHeight) {}
    public void setColorFilter(int color) {}
}
