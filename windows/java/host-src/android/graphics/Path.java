package android.graphics;

public class Path {

    public enum FillType {WINDING, EVEN_ODD, INVERSE_WINDING, INVERSE_EVEN_ODD}

    public enum Direction {CW, CCW}

    public Path() {
    }

    public Path(Path src) {
    }

    public void setFillType(FillType ft) {}
    public FillType getFillType() { return FillType.WINDING; }
    public void moveTo(float x, float y) {}
    public void rMoveTo(float dx, float dy) {}
    public void lineTo(float x, float y) {}
    public void rLineTo(float dx, float dy) {}
    public void quadTo(float x1, float y1, float x2, float y2) {}
    public void rQuadTo(float dx1, float dy1, float dx2, float dy2) {}
    public void cubicTo(float x1, float y1, float x2, float y2, float x3, float y3) {}
    public void rCubicTo(float x1, float y1, float x2, float y2, float x3, float y3) {}
    public void close() {}
    public void reset() {}
    public void rewind() {}
    public void addRect(float left, float top, float right, float bottom, Direction dir) {}
    public void addCircle(float x, float y, float radius, Direction dir) {}
    public void addRoundRect(float left, float top, float right, float bottom, float rx, float ry, Direction dir) {}
    public boolean isEmpty() { return true; }
}
