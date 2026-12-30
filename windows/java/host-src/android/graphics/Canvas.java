package android.graphics;

public class Canvas {
    private final Bitmap bitmap;

    public Canvas() {
        this.bitmap = null;
    }

    public Canvas(Bitmap bitmap) {
        this.bitmap = bitmap;
    }

    public void setBitmap(Bitmap bitmap) {
    }

    public int getWidth() { return bitmap != null ? bitmap.getWidth() : 1920; }
    public int getHeight() { return bitmap != null ? bitmap.getHeight() : 1080; }
    public void drawColor(int color) {}
    public void drawPath(Path path, Paint paint) {}
    public void drawBitmap(Bitmap bitmap, float left, float top, Paint paint) {}
    public void drawBitmap(Bitmap bitmap, Rect src, Rect dst, Paint paint) {}
    public void drawRect(float left, float top, float right, float bottom, Paint paint) {}
    public void drawRect(Rect r, Paint paint) {}
    public void drawCircle(float cx, float cy, float radius, Paint paint) {}
    public void drawLine(float startX, float startY, float stopX, float stopY, Paint paint) {}
    public void drawText(String text, float x, float y, Paint paint) {}
    public int save() { return 1; }
    public void restore() {}
    public void translate(float dx, float dy) {}
    public void scale(float sx, float sy) {}
    public void rotate(float degrees) {}
    public boolean clipRect(Rect rect) { return true; }
}
