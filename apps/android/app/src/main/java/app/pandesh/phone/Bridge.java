package app.pandesh.phone;

import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** What the PC's page may ask the app for. Only that page ever runs in the app's window (MainActivity sends every other address to the browser). */
final class Bridge {
    static final int VERSION = 3;
    private static final int MOST_FILES = 10;
    private static final int MOST_BYTES = 20 * 1024 * 1024;

    private final MainActivity app;
    private final Store store;
    private String text, way;
    private boolean send;
    private List<Uri> files = new ArrayList<>();

    Bridge(MainActivity app, Store store) { this.app = app; this.store = store; }

    @SuppressWarnings("deprecation")
    synchronized void share(Intent in) {
        CharSequence said = in.getCharSequenceExtra(Intent.EXTRA_TEXT), subject = in.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
        text = said == null ? null : subject == null || said.toString().contains(subject) ? said.toString() : subject + "\n" + said;
        files = new ArrayList<>(); send = false;
        if (Intent.ACTION_SEND_MULTIPLE.equals(in.getAction())) {
            List<Uri> many = Build.VERSION.SDK_INT >= 33 ? in.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class) : in.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (many != null) for (Uri u : many) add(u);
        } else add(Build.VERSION.SDK_INT >= 33 ? in.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class) : in.getParcelableExtra(Intent.EXTRA_STREAM));
    }
    /** Another app may hand over an address inside this app's own folder; only what its owner serves is taken. */
    private void add(Uri u) {
        if (u != null && files.size() < MOST_FILES && ContentResolver.SCHEME_CONTENT.equals(u.getScheme()) && !String.valueOf(u.getAuthority()).startsWith(app.getPackageName())) files.add(u);
    }

    /** A button outside the page: "talk" or "type". */
    synchronized void go(String way) { this.way = way; }
    @JavascriptInterface public synchronized String go() { String w = way; way = null; return w == null ? "" : w; }
    @JavascriptInterface public void keyboard() { app.runOnUiThread(app::keyboard); }

    /** "widget" on the home screen or "tile" in the quick settings; Android asks the person itself. */
    @JavascriptInterface public void add(String what) { app.runOnUiThread(() -> app.add(what)); }

    /** A question from the assistant's panel: the person sent it there already, so the page sends it on. */
    synchronized void ask(Assist.Question q) { text = q.text; send = true; files = new ArrayList<>(); if (q.picture) files.add(Photos.uri(app)); }

    /** The picture the camera just took, the same way as one that another app shares. With words it was taken for one purpose and goes at once. */
    synchronized void photo(String words) { text = words; send = words != null; files = new ArrayList<>(); files.add(Photos.uri(app)); }

    @JavascriptInterface public int version() { return VERSION; }
    /** The Pandesh build this app came with. */
    @JavascriptInterface public int build() {
        try { return (int) (Build.VERSION.SDK_INT >= 28 ? app.getPackageManager().getPackageInfo(app.getPackageName(), 0).getLongVersionCode() : app.getPackageManager().getPackageInfo(app.getPackageName(), 0).versionCode); }
        catch (PackageManager.NameNotFoundException e) { return 0; }
    }

    /** {"text": "...", "files": [{"name": "...", "type": "..."}]}, or "" when nothing waits. */
    @JavascriptInterface public synchronized String shared() {
        if (text == null && files.isEmpty()) return "";
        try {
            JSONArray list = new JSONArray();
            for (Uri u : files) list.put(new JSONObject().put("name", name(u)).put("type", String.valueOf(app.getContentResolver().getType(u))));
            return new JSONObject().put("text", text == null ? "" : text).put("files", list).put("send", send).toString();
        } catch (JSONException e) { return ""; }
    }

    /** One shared file as base64, or "" when it is too large or can no longer be read. */
    @JavascriptInterface public String sharedFile(int i) {
        Uri u;
        synchronized (this) { if (i < 0 || i >= files.size()) return ""; u = files.get(i); }
        try (InputStream in = app.getContentResolver().openInputStream(u); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] part = new byte[65536];
            for (int n; in != null && (n = in.read(part)) > 0; ) { out.write(part, 0, n); if (out.size() > MOST_BYTES) return ""; }
            return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
        } catch (Exception e) { return ""; }
    }

    @JavascriptInterface public synchronized void sharedTaken() { text = null; send = false; files = new ArrayList<>(); }

    @JavascriptInterface public boolean alertsOn() { return store.alerts(); }
    @JavascriptInterface public void setAlerts(boolean on) { app.runOnUiThread(() -> app.wantAlerts(on)); }

    private String name(Uri u) {
        try (Cursor c = app.getContentResolver().query(u, new String[] {OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) return c.getString(0);
        } catch (Exception ignored) { /* a plain name then */ }
        return "file";
    }
}
