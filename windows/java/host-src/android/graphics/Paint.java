package android.graphics;

public class Paint {
    public static final int ANTI_ALIAS_FLAG = 1;
    public static final int FILTER_BITMAP_FLAG = 2;
    public static final int DITHER_FLAG = 4;

    public enum Style {FILL, STROKE, FILL_AND_STROKE}

    public enum Align {LEFT, CENTER, RIGHT}

    public enum Cap {BUTT, ROUND, SQUARE}

    public enum Join {MITER, ROUND, BEVEL}

    private int color = 0xFF000000;
    private Style style = Style.FILL;
    private float textSize = 12f;
    private float strokeWidth;
    private boolean antiAlias;
    private Typeface typeface;
    private Align textAlign = Align.LEFT;

    public Paint() {
    }

    public Paint(int flags) {
        antiAlias = (flags & ANTI_ALIAS_FLAG) != 0;
    }

    public Paint(Paint paint) {
        if (paint != null) {
            color = paint.color;
            style = paint.style;
            textSize = paint.textSize;
            strokeWidth = paint.strokeWidth;
            antiAlias = paint.antiAlias;
            typeface = paint.typeface;
            textAlign = paint.textAlign;
        }
    }

    public void setColor(int color) { this.color = color; }
    public int getColor() { return color; }
    public void setAlpha(int a) { color = (color & 0x00FFFFFF) | ((a & 0xFF) << 24); }
    public int getAlpha() { return (color >>> 24) & 0xFF; }
    public void setStyle(Style style) { this.style = style; }
    public Style getStyle() { return style; }
    public void setAntiAlias(boolean aa) { antiAlias = aa; }
    public boolean isAntiAlias() { return antiAlias; }
    public void setTextSize(float textSize) { this.textSize = textSize; }
    public float getTextSize() { return textSize; }
    public void setStrokeWidth(float width) { strokeWidth = width; }
    public float getStrokeWidth() { return strokeWidth; }
    public Typeface setTypeface(Typeface typeface) { this.typeface = typeface; return typeface; }
    public Typeface getTypeface() { return typeface; }
    public void setTextAlign(Align align) { textAlign = align; }
    public Align getTextAlign() { return textAlign; }
    public void setStrokeCap(Cap cap) {}
    public void setStrokeJoin(Join join) {}
    public void setFakeBoldText(boolean fakeBoldText) {}
    public void setUnderlineText(boolean underlineText) {}
    public float measureText(String text) { return text == null ? 0f : text.length() * textSize * 0.6f; }
    public float measureText(CharSequence text, int start, int end) { return (end - start) * textSize * 0.6f; }
    public void reset() {}
}
