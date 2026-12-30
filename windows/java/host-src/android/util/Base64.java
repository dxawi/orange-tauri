package android.util;

import java.nio.charset.StandardCharsets;

/** 安卓 Base64 桩：真实现，容忍缺 padding / 换行 / url-safe 混用。 */
public class Base64 {
    public static final int DEFAULT = 0;
    public static final int NO_PADDING = 1;
    public static final int NO_WRAP = 2;
    public static final int CRLF = 4;
    public static final int URL_SAFE = 8;
    public static final int NO_CLOSE = 16;

    public static String encodeToString(byte[] input, int flags) {
        String encoded;
        if ((flags & URL_SAFE) != 0) {
            encoded = java.util.Base64.getUrlEncoder().encodeToString(input);
        } else if ((flags & NO_WRAP) != 0) {
            encoded = java.util.Base64.getEncoder().encodeToString(input);
        } else {
            // 安卓 DEFAULT 每 76 字符换行
            encoded = java.util.Base64.getMimeEncoder(76,
                    ((flags & CRLF) != 0 ? "\r\n" : "\n").getBytes(StandardCharsets.UTF_8))
                    .encodeToString(input);
        }
        if ((flags & NO_PADDING) != 0) encoded = encoded.replace("=", "");
        return encoded;
    }

    public static byte[] encode(byte[] input, int flags) {
        return encodeToString(input, flags).getBytes(StandardCharsets.UTF_8);
    }

    public static byte[] decode(String str, int flags) {
        if (str == null) return new byte[0];
        String cleaned = str.replaceAll("\\s", "");
        // 补齐 padding
        int rem = cleaned.length() % 4;
        if (rem == 2) cleaned += "==";
        else if (rem == 3) cleaned += "=";
        try {
            return java.util.Base64.getMimeDecoder().decode(cleaned);
        } catch (IllegalArgumentException e) {
            return java.util.Base64.getUrlDecoder().decode(cleaned);
        }
    }

    public static byte[] decode(byte[] input, int flags) {
        return decode(new String(input, StandardCharsets.UTF_8), flags);
    }
}
