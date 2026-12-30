package android.graphics.drawable;

public class GradientDrawable extends Drawable {
    public static final int RECTANGLE = 0;
    public static final int OVAL = 1;
    public static final int LINE = 2;
    public static final int RING = 3;
    public static final int LINEAR_GRADIENT = 0;
    public static final int RADIAL_GRADIENT = 1;
    public static final int SWEEP_GRADIENT = 2;

    public enum Orientation {
        TOP_BOTTOM, TR_BL, RIGHT_LEFT, BR_TL, BOTTOM_TOP, BL_TR, LEFT_RIGHT, TL_BR
    }

    private int shape = RECTANGLE;
    private int color;

    public GradientDrawable() {
    }

    public GradientDrawable(Orientation orientation, int[] colors) {
    }

    public void setShape(int shape) { this.shape = shape; }
    public int getShape() { return shape; }
    public void setColor(int color) { this.color = color; }
    public void setColors(int[] colors) {}
    public void setCornerRadius(float radius) {}
    public void setCornerRadii(float[] radii) {}
    public void setStroke(int width, int color) {}
    public void setStroke(int width, int color, float dashWidth, float dashGap) {}
    public void setGradientType(int gradient) {}
    public void setSize(int width, int height) {}
    public void setAlpha(int alpha) { super.setAlpha(alpha); }
}
