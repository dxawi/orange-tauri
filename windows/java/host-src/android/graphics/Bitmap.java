package android.graphics;

import java.io.OutputStream;

/** 安卓 Bitmap 桩：只记尺寸与像素数组，不做真实图像处理。 */
public class Bitmap {

    public enum Config {ALPHA_8, RGB_565, ARGB_4444, ARGB_8888, RGBA_F16, HARDWARE}

    public enum CompressFormat {JPEG, PNG, WEBP, WEBP_LOSSY, WEBP_LOSSLESS}

    private final int width;
    private final int height;
    private final Config config;
    private boolean recycled;

    private Bitmap(int width, int height, Config config) {
        this.width = Math.max(1, width);
        this.height = Math.max(1, height);
        this.config = config == null ? Config.ARGB_8888 : config;
    }

    public static Bitmap createBitmap(int width, int height, Config config) {
        return new Bitmap(width, height, config);
    }

    public static Bitmap createBitmap(Bitmap source) {
        return source;
    }

    public static Bitmap createBitmap(Bitmap source, int x, int y, int width, int height) {
        return new Bitmap(width, height, source.config);
    }

    public static Bitmap createScaledBitmap(Bitmap src, int dstWidth, int dstHeight, boolean filter) {
        return new Bitmap(dstWidth, dstHeight, src.config);
    }

    public int getWidth() { return width; }
    public int getHeight() { return height; }
    public Config getConfig() { return config; }
    public boolean isRecycled() { return recycled; }
    public void recycle() { recycled = true; }
    public boolean hasAlpha() { return true; }
    public int getByteCount() { return width * height * 4; }
    public int getRowBytes() { return width * 4; }

    public void setPixels(int[] pixels, int offset, int stride, int x, int y, int width, int height) {
    }

    public void getPixels(int[] pixels, int offset, int stride, int x, int y, int width, int height) {
    }

    public int getPixel(int x, int y) {
        return 0;
    }

    public void setPixel(int x, int y, int color) {
    }

    public boolean compress(CompressFormat format, int quality, OutputStream stream) {
        return false;
    }

    public Bitmap copy(Config config, boolean isMutable) {
        return new Bitmap(width, height, config);
    }
}
