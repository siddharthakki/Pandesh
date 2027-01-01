package app.pandesh.phone;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;
import android.os.IBinder;
import android.webkit.CookieManager;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * One quiet line to the person's own PC: it asks "anything new?", the PC answers when there is something or after some seconds. No push service and no
 * other server sees an alert. Each alert has a number; the last one shown is kept, so none comes twice and none is lost while the line was down.
 */
public final class AlertService extends Service {
    private static final String LINE = "line", ALERTS = "alerts";
    private static final int LINE_ID = 1, LOST_ID = 2;
    private static final int WAIT_S = 50;

    private final Object bell = new Object();
    private volatile Thread worker;
    private ConnectivityManager.NetworkCallback watch;

    static void start(Context c) {
        try { c.startForegroundService(new Intent(c, AlertService.class)); } catch (RuntimeException e) { /* Android allows no start right now; the next opening of the app does it */ }
    }
    static void stop(Context c) { c.stopService(new Intent(c, AlertService.class)); }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public void onCreate() {
        NotificationManager n = getSystemService(NotificationManager.class);
        NotificationChannel line = new NotificationChannel(LINE, getString(R.string.line_channel), NotificationManager.IMPORTANCE_MIN);
        line.setShowBadge(false);
        n.createNotificationChannel(line);
        n.createNotificationChannel(new NotificationChannel(ALERTS, getString(R.string.alert_channel), NotificationManager.IMPORTANCE_HIGH));
        watch = new ConnectivityManager.NetworkCallback() { @Override public void onAvailable(Network net) { synchronized (bell) { bell.notifyAll(); } } };
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(watch);
    }

    @Override public int onStartCommand(Intent i, int flags, int id) {
        Notification on = new Notification.Builder(this, LINE).setSmallIcon(R.drawable.note).setContentTitle(getString(R.string.line_on)).setContentIntent(open()).setOngoing(true).build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(LINE_ID, on, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE); else startForeground(LINE_ID, on);
        if (worker == null) { Thread t = new Thread(this::listen, "alerts"); worker = t; t.start(); }
        return START_STICKY;
    }

    @Override public void onDestroy() {
        Thread t = worker; worker = null;
        if (t != null) t.interrupt();
        getSystemService(ConnectivityManager.class).unregisterNetworkCallback(watch);
    }

    private void listen() {
        Store store = new Store(this);
        long pause = 5_000;
        while (worker == Thread.currentThread() && store.alerts() && store.origin() != null) {
            try {
                int status = ask(store);
                if (status == 200) { pause = 5_000; continue; }
                // The PC no longer knows this phone: asking on would change nothing, so it is said once and the line ends.
                if (status == 401) { store.alerts(false); show(LOST_ID, getString(R.string.lost_title), getString(R.string.lost_text)); break; }
            } catch (IOException | RuntimeException | org.json.JSONException e) { /* PC off, no network, Tailscale off: again later */ }
            synchronized (bell) { try { bell.wait(pause); } catch (InterruptedException e) { break; } }
            pause = Math.min(pause * 2, 5 * 60_000);
        }
        if (worker == Thread.currentThread()) stopSelf();
    }

    private int ask(Store store) throws IOException, org.json.JSONException {
        String origin = store.origin();
        String cookie = CookieManager.getInstance().getCookie(origin + "/");
        if (cookie == null) return 401;
        HttpURLConnection c = (HttpURLConnection) new URL(origin + "/api/app/alerts?after=" + store.seen() + "&wait=" + WAIT_S).openConnection();
        try {
            c.setInstanceFollowRedirects(false); // the session goes to this one address and nowhere else
            c.setUseCaches(false);
            c.setConnectTimeout(15_000);
            c.setReadTimeout((WAIT_S + 20) * 1000);
            c.setRequestProperty("Cookie", cookie);
            c.setRequestProperty("User-Agent", "PandeshApp/" + Bridge.VERSION + " (Android " + Build.VERSION.RELEASE + ")");
            int status = c.getResponseCode();
            if (status != 200) return status;
            JSONObject said = new JSONObject(read(c.getInputStream()));
            // The PC counts from the start again after its list was lost: what it says now is the truth.
            long last = said.getLong("last");
            JSONArray list = said.getJSONArray("alerts");
            for (int i = 0; i < list.length(); i++) {
                JSONObject a = list.getJSONObject(i);
                show(1000 + (int) (a.getLong("n") % 100_000), a.getString("title"), a.getString("body"));
            }
            if (last != store.seen()) store.seen(last);
            return 200;
        } finally { c.disconnect(); }
    }

    private static String read(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] part = new byte[8192];
        for (int n; (n = in.read(part)) > 0; ) { out.write(part, 0, n); if (out.size() > 1_000_000) throw new IOException("too long"); }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    private PendingIntent open() { return PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE); }

    private void show(int id, String title, String text) {
        getSystemService(NotificationManager.class).notify(id, new Notification.Builder(this, ALERTS).setSmallIcon(R.drawable.note).setContentTitle(title).setContentText(text)
            .setStyle(new Notification.BigTextStyle().bigText(text)).setContentIntent(open()).setAutoCancel(true).build());
    }
}
