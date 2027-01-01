package app.pandesh.phone;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.ConnectivityManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * New versions of the apps on this phone, from the person's own PC. Only an app that is installed already, only newer, only signed with the same key
 * (Android checks that again). What Android lets an app do by itself happens while the screen is off; for the rest the person is asked once.
 */
final class Updates {
    static final int MOST_TRIES = 3;
    private static final long LARGE = 20L << 20, LOOK_MS = 40_000;
    private static final AtomicBoolean busy = new AtomicBoolean();
    private static String looked = "";
    private static long lookedAt;
    /** One installation at a time: Android answers it later, in UpdateSaid. */
    private static volatile long installing;

    /** One version of one app, as the PC offers it. */
    private static final class Offer {
        final String pkg, name, version, sha, key;
        final long code, bytes;
        Offer(JSONObject a) throws JSONException {
            pkg = a.getString("package"); name = a.getString("name"); version = a.getString("versionName"); sha = a.getString("sha256");
            code = a.getLong("versionCode"); bytes = a.getLong("bytes");
            if (!sha.matches("[0-9a-f]{64}")) throw new JSONException("sha256");
            key = pkg + ":" + code + ":" + sha.substring(0, 8);
        }
    }

    // The rules, without Android around them.
    static boolean quiet(int sdk, boolean own, boolean ours, boolean androidAsked) { return sdk >= 31 && (own || ours) && !androidAsked; }
    static boolean due(int tries, long at, long now) { return tries < MOST_TRIES && now >= at; }
    static long next(int tries, long now) { return now + 10L * 60_000 * tries; }

    /** With every answer of the PC. The mark changes when it has something else; once all of it is settled, nothing is asked any more. */
    static void heard(Context c, Store store, String mark) {
        if (mark.isEmpty() || mark.equals(store.offer())) return;
        long now = SystemClock.elapsedRealtime();
        if (mark.equals(looked) && now - lookedAt < LOOK_MS) return;
        if (!busy.compareAndSet(false, true)) return;
        looked = mark; lookedAt = now;
        new Thread(() -> { try { if (look(c, store, null)) store.offer(mark); } catch (IOException | JSONException | RuntimeException e) { /* again with a later answer */ } finally { busy.set(false); } }, "updates").start();
    }

    /** The person tapped "install". False when nothing could be started. */
    static boolean now(Context c, String pkg) {
        for (int i = 0; i < 20 && !busy.compareAndSet(false, true); i++) { SystemClock.sleep(500); if (i == 19) return false; }
        try { installing = 0; look(c, new Store(c), pkg); return installing != 0; }
        catch (IOException | JSONException | RuntimeException e) { return false; }
        finally { busy.set(false); }
    }

    /** True when nothing is left to do with what the PC has. */
    private static boolean look(Context c, Store store, String asked) throws IOException, JSONException {
        Pc pc = Pc.get(store, "/api/app/updates", 30);
        if (pc.status != 200) return false;
        List<Offer> offers = new ArrayList<>();
        JSONArray apps = pc.said.getJSONArray("apps");
        for (int i = 0; i < apps.length(); i++) offers.add(new Offer(apps.getJSONObject(i)));
        offers.sort((a, b) -> Boolean.compare(a.pkg.equals(c.getPackageName()), b.pkg.equals(c.getPackageName()))); // the update of this app ends this app
        Set<String> open = new HashSet<>();
        boolean settled = true;
        PowerManager.WakeLock awake = c.getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "pandesh:updates");
        awake.acquire(20 * 60_000);
        try {
            for (Offer o : offers) {
                PackageInfo have = installed(c, o.pkg);
                if (have == null || code(have) >= o.code) continue;
                open.add(o.key);
                if (!one(c, store, o, have, o.pkg.equals(asked))) settled = false;
            }
        } finally { awake.release(); }
        tidy(c, store, open);
        return settled;
    }

    /** True when this one is done with: it was given up. An installed one never comes here. */
    private static boolean one(Context c, Store store, Offer o, PackageInfo have, boolean asked) throws JSONException {
        if (asked) set(store, o, "n", 0, "at", 0L);
        JSONObject s = state(store, o.key);
        long now = System.currentTimeMillis();
        if (s.optInt("n") >= MOST_TRIES) return true;
        if (!due(s.optInt("n"), s.optLong("at"), now) || SystemClock.elapsedRealtime() - installing < 5 * 60_000 && installing != 0) return false;
        if (!c.getPackageManager().canRequestPackageInstalls()) {
            if (!s.optBoolean("allow")) { set(store, o, "allow", true); note(c, "allow", AlertService.ALERTS, c.getString(R.string.up_allow_title), c.getString(R.string.up_allow_text), PendingIntent.getActivity(c, 21, allow(c), PendingIntent.FLAG_IMMUTABLE)); }
            return false;
        }
        c.getSystemService(NotificationManager.class).cancel("allow", 0);
        File f = new File(dir(c), o.key.replace(':', '_') + ".apk");
        if (!f.isFile() || f.length() != o.bytes) {
            if (!asked && o.bytes > LARGE && c.getSystemService(ConnectivityManager.class).isActiveNetworkMetered()) return false;
            int n = s.optInt("n") + 1;
            set(store, o, "n", n, "at", next(n, now)); // written first: a try that ends the app counts too
            try { fetch(store, o, f); } catch (IOException | NoSuchAlgorithmException e) { return n >= MOST_TRIES && failed(c, store, o, e.getMessage()); }
            String wrong = wrong(c, o, have, f);
            if (wrong != null) { f.delete(); return failed(c, store, o, wrong); }
            set(store, o, "n", 0, "at", 0L);
            s = state(store, o.key);
        }
        boolean quiet = quiet(Build.VERSION.SDK_INT, o.pkg.equals(c.getPackageName()), c.getPackageName().equals(installer(c, o.pkg)), s.optBoolean("ask"));
        if (asked || quiet && !c.getSystemService(PowerManager.class).isInteractive()) {
            int n = s.optInt("n") + 1;
            set(store, o, "n", n, "at", next(n, now));
            try { install(c, o, f); } catch (IOException | RuntimeException e) { installing = 0; if (n >= MOST_TRIES || asked) return failed(c, store, o, e.getMessage()); }
        } else if (!s.optBoolean("told")) {
            set(store, o, "told", true);
            note(c, o.pkg, quiet ? AlertService.WORK : AlertService.ALERTS, c.getString(R.string.up_ready_title, o.name, o.version), c.getString(quiet ? R.string.up_ready_quiet : R.string.up_ready_text),
                PendingIntent.getActivity(c, o.pkg.hashCode(), new Intent(c, UpdateNow.class).setData(Uri.fromParts("package", o.pkg, null)), PendingIntent.FLAG_IMMUTABLE));
        }
        return false;
    }

    private static void fetch(Store store, Offer o, File f) throws IOException, NoSuchAlgorithmException {
        File part = new File(f.getPath() + ".part");
        try {
            MessageDigest d = MessageDigest.getInstance("SHA-256");
            Pc.fetch(store, "/api/app/update?package=" + Uri.encode(o.pkg), part, o.bytes, d);
            StringBuilder hex = new StringBuilder();
            for (byte b : d.digest()) hex.append(String.format("%02x", b));
            if (!hex.toString().equals(o.sha)) throw new IOException("The file did not arrive whole.");
            if (!part.renameTo(f)) throw new IOException("The phone could not keep the file.");
        } finally { part.delete(); }
    }

    /** What the PC said about the file is not believed: the file itself has to be this app, newer, with the key of the installed one. */
    private static String wrong(Context c, Offer o, PackageInfo have, File f) {
        PackageInfo got = c.getPackageManager().getPackageArchiveInfo(f.getPath(), keys());
        if (got == null || !o.pkg.equals(got.packageName) || code(got) != o.code) return c.getString(R.string.up_other);
        Set<Signature> mine = signers(have), its = signers(got);
        return mine.isEmpty() || its.isEmpty() || mine.equals(its) ? null : c.getString(R.string.up_key); // not readable on some phones: Android compares them again itself
    }
    @SuppressWarnings("deprecation") private static int keys() { return Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES; }
    @SuppressWarnings("deprecation") private static Set<Signature> signers(PackageInfo p) {
        Signature[] s = Build.VERSION.SDK_INT < 28 ? p.signatures : p.signingInfo == null ? null : p.signingInfo.getApkContentsSigners();
        return s == null ? Set.of() : new HashSet<>(Arrays.asList(s));
    }
    @SuppressWarnings("deprecation") private static long code(PackageInfo p) { return Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode; }
    private static PackageInfo installed(Context c, String pkg) { try { return c.getPackageManager().getPackageInfo(pkg, keys()); } catch (PackageManager.NameNotFoundException e) { return null; } }
    private static String installer(Context c, String pkg) {
        if (Build.VERSION.SDK_INT < 30) return null;
        try { return c.getPackageManager().getInstallSourceInfo(pkg).getInstallingPackageName(); } catch (PackageManager.NameNotFoundException e) { return null; }
    }

    private static void install(Context c, Offer o, File f) throws IOException {
        PackageInstaller all = c.getPackageManager().getPackageInstaller();
        for (PackageInstaller.SessionInfo old : all.getMySessions()) try { all.abandonSession(old.getSessionId()); } catch (RuntimeException e) { /* it is over already */ }
        PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        p.setAppPackageName(o.pkg);
        p.setSize(f.length());
        if (Build.VERSION.SDK_INT >= 31) p.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        int id = all.createSession(p);
        try (PackageInstaller.Session s = all.openSession(id)) {
            try (InputStream in = new FileInputStream(f); OutputStream out = s.openWrite("app.apk", 0, f.length())) {
                byte[] part = new byte[1 << 16];
                for (int n; (n = in.read(part)) > 0; ) out.write(part, 0, n);
                s.fsync(out);
            }
            Intent said = new Intent(c, UpdateSaid.class).putExtra("package", o.pkg).putExtra("name", o.name).putExtra("version", o.version).putExtra("key", o.key);
            installing = SystemClock.elapsedRealtime();
            s.commit(PendingIntent.getBroadcast(c, id, said, PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0)).getIntentSender()); // Android writes its answer into it
        } catch (IOException | RuntimeException e) { try { all.abandonSession(id); } catch (RuntimeException gone) { /* fine */ } throw e; }
    }

    /** Android's answer. */
    static void said(Context c, Intent in) {
        Store store = new Store(c);
        String pkg = in.getStringExtra("package"), name = in.getStringExtra("name"), key = in.getStringExtra("key");
        if (pkg == null || key == null) return;
        int status = in.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        UpdateNow screen = UpdateNow.open;
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent ask = Build.VERSION.SDK_INT >= 33 ? in.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class) : in.getParcelableExtra(Intent.EXTRA_INTENT);
            if (screen != null && ask != null) { screen.startActivity(ask); return; }
            // Android wants to ask, and the person is not here: from now on this version waits for their tap.
            set(store, key, "ask", true, "told", false, "n", 0, "at", 0L);
            installing = 0;
            return;
        }
        installing = 0;
        if (screen != null) screen.finish();
        if (status == PackageInstaller.STATUS_SUCCESS) { done(c, store, pkg, name, in.getStringExtra("version")); return; }
        // A no is a no: this version is not brought up again. It stays in "What Pandesh may do".
        if (status == PackageInstaller.STATUS_FAILURE_ABORTED) { set(store, key, "n", MOST_TRIES); c.getSystemService(NotificationManager.class).cancel(pkg, 0); return; }
        if (screen != null || state(store, key).optInt("n") >= MOST_TRIES) { set(store, key, "n", MOST_TRIES); sorry(c, pkg, name, in.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)); }
    }

    /** This app was replaced, and the new one starts: said once, when it was this update. */
    static void fresh(Context c) {
        Store store = new Store(c);
        PackageInfo me = installed(c, c.getPackageName());
        for (Iterator<String> i = store.updates().keys(); me != null && i.hasNext(); ) if (i.next().startsWith(c.getPackageName() + ":" + code(me) + ":")) { done(c, store, c.getPackageName(), c.getString(R.string.app_name), me.versionName); return; }
    }

    private static void done(Context c, Store store, String pkg, String name, String version) {
        forget(store, pkg);
        File[] files = dir(c).listFiles((d, n) -> n.startsWith(pkg + "_"));
        if (files != null) for (File f : files) f.delete();
        // The microphone may only be switched on by the open app, so an update of this one ends the listening.
        boolean deaf = pkg.equals(c.getPackageName()) && !store.wake().equals("off");
        note(c, pkg, deaf ? AlertService.ALERTS : AlertService.WORK, c.getString(R.string.up_done_title, name, version), c.getString(deaf ? R.string.up_done_wake : R.string.up_done_text), AlertService.open(c));
    }
    private static boolean failed(Context c, Store store, Offer o, String why) { set(store, o, "n", MOST_TRIES); sorry(c, o.pkg, o.name, why); return true; }
    private static void sorry(Context c, String pkg, String name, String why) {
        note(c, pkg, AlertService.ALERTS, c.getString(R.string.up_failed_title, name), c.getString(R.string.up_failed_text, why == null ? "?" : why), PendingIntent.getActivity(c, 22, new Intent(c, Abilities.class), PendingIntent.FLAG_IMMUTABLE));
    }

    static Intent allow(Context c) { return new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + c.getPackageName())); }
    private static File dir(Context c) { File d = new File(c.getCacheDir(), "updates"); d.mkdirs(); return d; }
    private static void note(Context c, String tag, String channel, String title, String text, PendingIntent go) {
        AlertService.channels(c);
        c.getSystemService(NotificationManager.class).notify(tag, 0, new Notification.Builder(c, channel).setSmallIcon(R.drawable.note).setContentTitle(title).setContentText(text)
            .setStyle(new Notification.BigTextStyle().bigText(text)).setContentIntent(go).setAutoCancel(true).setOnlyAlertOnce(true).build());
    }

    // What is remembered of each version: tries (n), not before (at), and what the person was told (allow, told, ask).
    private static synchronized JSONObject state(Store store, String key) { JSONObject s = store.updates().optJSONObject(key); return s == null ? new JSONObject() : s; }
    private static void set(Store store, Offer o, Object... pairs) { set(store, o.key, pairs); set(store, o.key, "name", o.name, "version", o.version, "package", o.pkg); }
    private static synchronized void set(Store store, String key, Object... pairs) {
        try {
            JSONObject all = store.updates(), s = all.optJSONObject(key);
            if (s == null) all.put(key, s = new JSONObject());
            String before = s.toString();
            for (int i = 0; i < pairs.length; i += 2) s.put((String) pairs[i], pairs[i + 1]);
            if (!before.equals(s.toString())) store.updates(all);
        } catch (JSONException e) { throw new IllegalStateException(e); }
    }
    private static synchronized void forget(Store store, String pkg) {
        JSONObject all = store.updates();
        List<String> keys = new ArrayList<>();
        for (Iterator<String> i = all.keys(); i.hasNext(); ) { String k = i.next(); if (k.startsWith(pkg + ":")) keys.add(k); }
        for (String k : keys) all.remove(k);
        if (!keys.isEmpty()) store.updates(all);
    }
    /** What is no longer on offer, or installed by now, is forgotten, its file with it. */
    private static synchronized void tidy(Context c, Store store, Set<String> open) {
        JSONObject all = store.updates();
        List<String> gone = new ArrayList<>();
        for (Iterator<String> i = all.keys(); i.hasNext(); ) { String k = i.next(); if (!open.contains(k)) gone.add(k); }
        for (String k : gone) { JSONObject s = all.optJSONObject(k); all.remove(k); if (s != null) c.getSystemService(NotificationManager.class).cancel(s.optString("package"), 0); }
        if (!gone.isEmpty()) store.updates(all);
        File[] files = dir(c).listFiles();
        if (files != null) for (File f : files) { boolean keep = false; for (String k : open) keep |= f.getName().equals(k.replace(':', '_') + ".apk"); if (!keep) f.delete(); }
    }
}
