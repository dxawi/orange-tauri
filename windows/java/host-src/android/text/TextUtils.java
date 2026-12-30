package android.text;

import java.util.regex.Pattern;

public class TextUtils {

    public enum TruncateAt {START, MIDDLE, END, MARQUEE}

    public static boolean isEmpty(CharSequence str) {
        return str == null || str.length() == 0;
    }

    public static boolean equals(CharSequence a, CharSequence b) {
        if (a == b) return true;
        if (a == null || b == null || a.length() != b.length()) return false;
        return a.toString().equals(b.toString());
    }

    public static String join(CharSequence delimiter, Iterable<?> tokens) {
        StringBuilder sb = new StringBuilder();
        boolean first = true;
        for (Object token : tokens) {
            if (!first) sb.append(delimiter);
            first = false;
            sb.append(token);
        }
        return sb.toString();
    }

    public static String join(CharSequence delimiter, Object[] tokens) {
        StringBuilder sb = new StringBuilder();
        boolean first = true;
        for (Object token : tokens) {
            if (!first) sb.append(delimiter);
            first = false;
            sb.append(token);
        }
        return sb.toString();
    }

    public static boolean isDigitsOnly(CharSequence str) {
        if (isEmpty(str)) return false;
        for (int i = 0; i < str.length(); i++) {
            if (!Character.isDigit(str.charAt(i))) return false;
        }
        return true;
    }

    public static String[] split(String text, String expression) {
        if (text == null || text.isEmpty()) return new String[0];
        return text.split(expression, -1);
    }

    public static String[] split(String text, Pattern pattern) {
        if (text == null || text.isEmpty()) return new String[0];
        return pattern.split(text, -1);
    }

    public static String htmlEncode(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                .replace("\"", "&quot;").replace("'", "&#39;");
    }

    public static CharSequence ellipsize(CharSequence text, android.graphics.Paint paint,
                                         float avail, TruncateAt where) {
        return text;
    }

    public static int getTrimmedLength(CharSequence s) {
        if (s == null) return 0;
        int start = 0, end = s.length();
        while (start < end && s.charAt(start) <= ' ') start++;
        while (end > start && s.charAt(end - 1) <= ' ') end--;
        return end - start;
    }

    public static boolean isGraphic(CharSequence str) {
        if (isEmpty(str)) return false;
        for (int i = 0; i < str.length(); i++) {
            if (!Character.isWhitespace(str.charAt(i))) return true;
        }
        return false;
    }
}
