package android.view;

import android.graphics.PixelFormat;
import android.os.IBinder;

public interface WindowManager extends ViewManager {

    Display getDefaultDisplay();

    void removeViewImmediate(View view);

    class LayoutParams extends ViewGroup.LayoutParams {
        public static final int TYPE_BASE_APPLICATION = 1;
        public static final int TYPE_APPLICATION = 2;
        public static final int TYPE_APPLICATION_PANEL = 1000;
        public static final int TYPE_APPLICATION_ATTACHED_DIALOG = 1003;
        public static final int TYPE_SYSTEM_ALERT = 2003;
        public static final int TYPE_APPLICATION_OVERLAY = 2038;
        public static final int FLAG_DIM_BEHIND = 0x00000002;
        public static final int FLAG_NOT_FOCUSABLE = 0x00000008;
        public static final int FLAG_NOT_TOUCHABLE = 0x00000010;
        public static final int FLAG_LAYOUT_IN_SCREEN = 0x00000100;
        public static final int FLAG_LAYOUT_NO_LIMITS = 0x00000200;
        public static final int FLAG_FULLSCREEN = 0x00000400;
        public static final int FLAG_KEEP_SCREEN_ON = 0x00000080;
        public static final int SOFT_INPUT_STATE_UNSPECIFIED = 0;
        public static final int SOFT_INPUT_ADJUST_RESIZE = 0x10;
        public static final int SOFT_INPUT_ADJUST_PAN = 0x20;

        public int x;
        public int y;
        public int type;
        public int flags;
        public int format = PixelFormat.OPAQUE;
        public int gravity;
        public int softInputMode;
        public float alpha = 1.0f;
        public float dimAmount = 1.0f;
        public int windowAnimations;
        public IBinder token;
        public CharSequence title;

        public LayoutParams() {
            super(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT);
            type = TYPE_APPLICATION;
        }

        public LayoutParams(int type) {
            super(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT);
            this.type = type;
        }

        public LayoutParams(int w, int h, int type, int flags, int format) {
            super(w, h);
            this.type = type;
            this.flags = flags;
            this.format = format;
        }

        public LayoutParams(int w, int h, int x, int y, int type, int flags, int format) {
            super(w, h);
            this.x = x;
            this.y = y;
            this.type = type;
            this.flags = flags;
            this.format = format;
        }
    }
}
