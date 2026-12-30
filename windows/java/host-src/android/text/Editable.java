package android.text;

/** 安卓 Editable 桩接口（EditText.getText 返回类型）。 */
public interface Editable extends CharSequence {
    Editable append(CharSequence text);

    Editable append(CharSequence text, int start, int end);

    Editable append(char text);

    Editable insert(int where, CharSequence text);

    Editable delete(int st, int en);

    Editable replace(int st, int en, CharSequence text);

    void clear();
}
