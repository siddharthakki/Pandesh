package app.pandesh.phone;

import android.os.Build;
import android.webkit.CookieManager;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.json.JSONException;
import org.json.JSONObject;

/** One call to the person's own PC, with the session of the page. Never on the main thread. */
final class Pc {
    final int status;
    final JSONObject said;
    private Pc(int status, JSONObject said) { this.status = status; this.said = said; }

    static Pc get(Store store, String path, int seconds) throws IOException { return call(store, path, null, null, seconds); }
    static Pc post(Store store, String path, JSONObject body) throws IOException { return post(store, path, body.toString().getBytes(StandardCharsets.UTF_8), "application/json"); }
    static Pc post(Store store, String path, byte[] body, String type) throws IOException { return call(store, path, body, type, 60); }

    private static Pc call(Store store, String path, byte[] body, String type, int seconds) throws IOException {
        HttpURLConnection c = open(store, path, seconds);
        if (c == null) return new Pc(401, new JSONObject());
        try {
            if (body != null) {
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", type);
                c.setFixedLengthStreamingMode(body.length);
                try (OutputStream o = c.getOutputStream()) { o.write(body); }
            }
            int status = c.getResponseCode();
            InputStream in = status < 400 ? c.getInputStream() : c.getErrorStream();
            JSONObject said = new JSONObject();
            // Something else than the PC may answer on the way (a hotel's sign-in page): that is not an answer of the PC.
            try { if (in != null) said = new JSONObject(read(in)); } catch (JSONException e) { if (status == 200) throw new IOException("not the PC"); }
            return new Pc(status, said);
        } finally { c.disconnect(); }
    }

    /** A file of exactly this size, and its checksum. */
    static void fetch(Store store, String path, File to, long bytes, MessageDigest sum) throws IOException {
        HttpURLConnection c = open(store, path, 60);
        if (c == null) throw new IOException("no session");
        try {
            if (c.getResponseCode() != 200) throw new IOException("The PC answered " + c.getResponseCode() + ".");
            long got = 0;
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(to)) {
                byte[] part = new byte[1 << 16];
                for (int n; (n = in.read(part)) > 0; ) { got += n; if (got > bytes) break; out.write(part, 0, n); sum.update(part, 0, n); }
            }
            if (got != bytes) throw new IOException("The file did not arrive whole.");
        } finally { c.disconnect(); }
    }

    /** Null when this phone has no session with the PC. */
    private static HttpURLConnection open(Store store, String path, int seconds) throws IOException {
        String origin = store.origin();
        if (origin == null) throw new IOException("no PC");
        String cookie = CookieManager.getInstance().getCookie(origin + "/");
        if (cookie == null) return null;
        HttpURLConnection c = (HttpURLConnection) new URL(origin + path).openConnection();
        c.setInstanceFollowRedirects(false); // the session goes to this one address and nowhere else
        c.setUseCaches(false);
        c.setConnectTimeout(15_000);
        c.setReadTimeout(seconds * 1000);
        c.setRequestProperty("Cookie", cookie);
        c.setRequestProperty("User-Agent", "PandeshApp/" + Bridge.VERSION + " (Android " + Build.VERSION.RELEASE + ")");
        return c;
    }

    private static String read(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] part = new byte[8192];
        for (int n; (n = in.read(part)) > 0; ) { out.write(part, 0, n); if (out.size() > 1_000_000) throw new IOException("too long"); }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }
}
