package android.view;

import android.graphics.Point;
import android.util.DisplayMetrics;

public class Display {
    public void getMetrics(DisplayMetrics outMetrics) {
    }

    public void getRealMetrics(DisplayMetrics outMetrics) {
    }

    public void getSize(Point outSize) {
        outSize.x = 1920;
        outSize.y = 1080;
    }

    public int getWidth() { return 1920; }
    public int getHeight() { return 1080; }
    public int getRotation() { return 0; }
}
