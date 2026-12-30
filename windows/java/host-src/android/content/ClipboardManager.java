package android.content;

/** 安卓 ClipboardManager 桩：只在进程内保存，不动系统剪贴板。 */
public class ClipboardManager {
    private static volatile ClipData primary;

    public void setPrimaryClip(ClipData clip) {
        primary = clip;
    }

    public ClipData getPrimaryClip() {
        return primary;
    }

    public boolean hasPrimaryClip() {
        return primary != null;
    }

    public void clearPrimaryClip() {
        primary = null;
    }

    public void setText(CharSequence text) {
        primary = ClipData.newPlainText("text", text);
    }

    public CharSequence getText() {
        if (primary == null || primary.getItemCount() == 0) return null;
        return primary.getItemAt(0).getText();
    }
}
