package app.pandesh.phone;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;

/** The one place the camera may write its picture to. It lies in the app's own cache, and the next picture takes its place. */
public final class Photos extends ContentProvider {
    static Uri uri(Context c) { return Uri.parse("content://" + c.getPackageName() + ".photos/photo.jpg"); }
    static File file(Context c) { return new File(c.getCacheDir(), "photo.jpg"); }

    @Override public boolean onCreate() { return true; }
    @Override public ParcelFileDescriptor openFile(Uri u, String mode) throws FileNotFoundException {
        if (!uri(getContext()).equals(u)) throw new FileNotFoundException();
        return ParcelFileDescriptor.open(file(getContext()), ParcelFileDescriptor.parseMode(mode));
    }
    @Override public String getType(Uri u) { return "image/jpeg"; }
    @Override public Cursor query(Uri u, String[] what, String s, String[] a, String o) { MatrixCursor c = new MatrixCursor(new String[] {OpenableColumns.DISPLAY_NAME}); c.addRow(new Object[] {"photo.jpg"}); return c; }
    @Override public Uri insert(Uri u, ContentValues v) { return null; }
    @Override public int update(Uri u, ContentValues v, String s, String[] a) { return 0; }
    @Override public int delete(Uri u, String s, String[] a) { return 0; }
}
