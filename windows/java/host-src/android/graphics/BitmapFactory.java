package android.graphics;

import java.io.InputStream;

public class BitmapFactory {

    public static class Options {
        public boolean inJustDecodeBounds;
        public int outWidth;
        public int outHeight;
        public String outMimeType;
        public int inSampleSize = 1;
        public Bitmap.Config inPreferredConfig;
    }

    public static Bitmap decodeByteArray(byte[] data, int offset, int length) {
        return decodeByteArray(data, offset, length, null);
    }

    public static Bitmap decodeByteArray(byte[] data, int offset, int length, Options opts) {
        if (opts != null && opts.inJustDecodeBounds) {
            opts.outWidth = 1;
            opts.outHeight = 1;
            return null;
        }
        return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
    }

    public static Bitmap decodeStream(InputStream is) {
        return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
    }

    public static Bitmap decodeStream(InputStream is, Rect outPadding, Options opts) {
        return decodeStream(is);
    }

    public static Bitmap decodeFile(String pathName) {
        return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
    }

    public static Bitmap decodeResource(android.content.res.Resources res, int id) {
        return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
    }
}
