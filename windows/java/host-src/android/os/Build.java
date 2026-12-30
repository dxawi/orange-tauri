package android.os;

public class Build {
    public static final String BOARD = "orange";
    public static final String BOOTLOADER = "unknown";
    public static final String BRAND = "orange";
    public static final String DEVICE = "windows";
    public static final String DISPLAY = "orange-windows";
    public static final String FINGERPRINT = "orange/windows/orange:13/orange/1:user/release-keys";
    public static final String HARDWARE = "windows";
    public static final String HOST = "orange";
    public static final String ID = "orange-windows";
    public static final String MANUFACTURER = "Orange";
    public static final String MODEL = "OrangeWindows";
    public static final String PRODUCT = "orange";
    public static final String TAGS = "release-keys";
    public static final String TYPE = "user";
    public static final String USER = "orange";
    public static final String[] SUPPORTED_ABIS = {"x86_64"};
    public static final String[] SUPPORTED_32_BIT_ABIS = {};
    public static final String[] SUPPORTED_64_BIT_ABIS = {"x86_64"};

    public static String getSerial() {
        return "unknown";
    }

    public static class VERSION {
        public static final String CODENAME = "REL";
        public static final String INCREMENTAL = "1";
        public static final String RELEASE = "13";
        public static final int SDK_INT = 33;
        public static final String SECURITY_PATCH = "2023-01-01";
    }

    public static class VERSION_CODES {
        public static final int BASE = 1;
        public static final int CUPCAKE = 3;
        public static final int DONUT = 4;
        public static final int ECLAIR = 5;
        public static final int FROYO = 8;
        public static final int GINGERBREAD = 9;
        public static final int HONEYCOMB = 11;
        public static final int ICE_CREAM_SANDWICH = 14;
        public static final int JELLY_BEAN = 16;
        public static final int JELLY_BEAN_MR1 = 17;
        public static final int JELLY_BEAN_MR2 = 18;
        public static final int KITKAT = 19;
        public static final int LOLLIPOP = 21;
        public static final int LOLLIPOP_MR1 = 22;
        public static final int M = 23;
        public static final int N = 24;
        public static final int N_MR1 = 25;
        public static final int O = 26;
        public static final int O_MR1 = 27;
        public static final int P = 28;
        public static final int Q = 29;
        public static final int R = 30;
        public static final int S = 31;
        public static final int S_V2 = 32;
        public static final int TIRAMISU = 33;
        public static final int UPSIDE_DOWN_CAKE = 34;
    }
}
