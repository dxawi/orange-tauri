package android.content;

import android.database.Cursor;
import android.net.Uri;

import java.io.FileNotFoundException;
import java.io.InputStream;
import java.io.OutputStream;

public class ContentResolver {
    public Cursor query(Uri uri, String[] projection, String selection,
                        String[] selectionArgs, String sortOrder) {
        return null;
    }

    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    public int update(Uri uri, ContentValues values, String where, String[] selectionArgs) {
        return 0;
    }

    public int delete(Uri uri, String where, String[] selectionArgs) {
        return 0;
    }

    public String getType(Uri uri) {
        return null;
    }

    public InputStream openInputStream(Uri uri) throws FileNotFoundException {
        throw new FileNotFoundException(String.valueOf(uri));
    }

    public OutputStream openOutputStream(Uri uri) throws FileNotFoundException {
        throw new FileNotFoundException(String.valueOf(uri));
    }

    public void notifyChange(Uri uri, Object observer) {
    }
}
