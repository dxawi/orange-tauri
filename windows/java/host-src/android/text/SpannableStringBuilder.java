package android.text;

/** Editable 的简单实现，内部就是 StringBuilder。 */
public class SpannableStringBuilder implements Editable {
    private final StringBuilder sb;

    public SpannableStringBuilder() {
        this.sb = new StringBuilder();
    }

    public SpannableStringBuilder(CharSequence text) {
        this.sb = new StringBuilder(text == null ? "" : text);
    }

    public Editable append(CharSequence text) { sb.append(text); return this; }
    public Editable append(CharSequence text, int start, int end) { sb.append(text, start, end); return this; }
    public Editable append(char text) { sb.append(text); return this; }
    public Editable insert(int where, CharSequence text) { sb.insert(where, text); return this; }
    public Editable delete(int st, int en) { sb.delete(st, en); return this; }
    public Editable replace(int st, int en, CharSequence text) { sb.replace(st, en, String.valueOf(text)); return this; }
    public void clear() { sb.setLength(0); }
    public int length() { return sb.length(); }
    public char charAt(int index) { return sb.charAt(index); }
    public CharSequence subSequence(int start, int end) { return sb.subSequence(start, end); }
    public String toString() { return sb.toString(); }
}
