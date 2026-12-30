package android.net.http;

public class SslError {
    public static final int SSL_NOTYETVALID = 0;
    public static final int SSL_EXPIRED = 1;
    public static final int SSL_IDMISMATCH = 2;
    public static final int SSL_UNTRUSTED = 3;
    public static final int SSL_DATE_INVALID = 4;
    public static final int SSL_INVALID = 5;

    private final int primaryError;

    public SslError(int error, String url) {
        this.primaryError = error;
    }

    public int getPrimaryError() {
        return primaryError;
    }

    public String getUrl() {
        return null;
    }

    public boolean hasError(int error) {
        return primaryError == error;
    }
}
