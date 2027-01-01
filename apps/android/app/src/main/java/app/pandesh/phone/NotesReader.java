package app.pandesh.phone;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import java.text.DateFormat;
import java.util.Date;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The phone's notifications, read only when the chat asks for them: nothing is collected and nothing is sent by itself. Android lets the person switch
 * this on and off in its own settings. Messages with a code for signing in or paying never leave the phone.
 */
public final class NotesReader extends NotificationListenerService {
    private static volatile NotesReader here;
    /** A code for one sign-in or payment: the word beside a number, in either order. */
    static final Pattern CODE = Pattern.compile("(?i)(?:\\b(?:code|kode|otp|tan|pin|2fa|passcode|one[- ]time|einmal\\w*|best(?:ä|ae)tigungs\\w*|verif\\w*|sicherheits\\w*|anmelde\\w*|login)\\b[\\s\\S]{0,80}?\\b\\d[\\d -]{2,9}\\d\\b|\\b\\d[\\d -]{2,9}\\d\\b[\\s\\S]{0,80}?\\b(?:code|kode|otp|tan|pin|2fa|passcode|one[- ]time|einmal\\w*|best(?:ä|ae)tigungs\\w*|verif\\w*|sicherheits\\w*|anmelde\\w*|login)\\b)");
    private static final int MOST = 50;

    static boolean on(Context c) {
        String all = Settings.Secure.getString(c.getContentResolver(), "enabled_notification_listeners");
        return all != null && all.contains(new ComponentName(c, NotesReader.class).flattenToString());
    }
    @Override public void onListenerConnected() { here = this; }
    @Override public void onListenerDisconnected() { here = null; }

    static JSONObject list(Context c) throws JSONException, Hands.No {
        JSONArray out = new JSONArray();
        StatusBarNotification[] all = now();
        java.util.Arrays.sort(all, (a, b) -> Long.compare(b.getPostTime(), a.getPostTime()));
        for (StatusBarNotification s : all) {
            Notification n = s.getNotification();
            // A player, a running download, the sum line above a group: no news.
            if (s.getPackageName().equals(c.getPackageName()) || s.isOngoing() || (n.flags & Notification.FLAG_GROUP_SUMMARY) != 0) continue;
            String title = text(n.extras, Notification.EXTRA_TITLE), body = text(n.extras, Notification.EXTRA_BIG_TEXT);
            if (body.isEmpty()) body = text(n.extras, Notification.EXTRA_TEXT);
            if (title.isEmpty() && body.isEmpty()) continue;
            if (CODE.matcher(title + " " + body).find()) continue;
            out.put(new JSONObject().put("key", key(s)).put("app", label(c, s.getPackageName())).put("title", cut(title, 120)).put("text", cut(body, 500))
                .put("when", DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(new Date(s.getPostTime()))).put("canReply", answer(n) != null));
            if (out.length() >= MOST) break;
        }
        return new JSONObject().put("notes", out);
    }

    static JSONObject reply(Context c, String key, String words) throws JSONException, Hands.No {
        for (StatusBarNotification s : now()) {
            if (!key(s).equals(key)) continue;
            Notification.Action a = answer(s.getNotification());
            if (a == null) break;
            Intent fill = new Intent();
            Bundle said = new Bundle();
            for (RemoteInput r : a.getRemoteInputs()) said.putCharSequence(r.getResultKey(), words);
            RemoteInput.addResultsToIntent(a.getRemoteInputs(), fill, said);
            try { a.actionIntent.send(c, 0, fill); } catch (PendingIntent.CanceledException e) { break; }
            return new JSONObject().put("app", label(c, s.getPackageName())).put("taken", taken(s));
        }
        throw new Hands.No("That message is no longer among the notifications, so it cannot be answered from there.");
    }

    /** An app that took an answer renews its notification or takes it away; one that did not leaves it as it was. */
    private static boolean taken(StatusBarNotification was) throws Hands.No {
        for (int i = 0; i < 15; i++) {
            try { Thread.sleep(200); } catch (InterruptedException e) { return false; }
            boolean there = false;
            for (StatusBarNotification s : now()) if (s.getKey().equals(was.getKey()) && s.getPostTime() == was.getPostTime()) there = true;
            if (!there) return true;
        }
        return false;
    }

    private static StatusBarNotification[] now() throws Hands.No {
        NotesReader r = here;
        try { StatusBarNotification[] all = r == null ? null : r.getActiveNotifications(); if (all != null) return all; } catch (RuntimeException e) { /* Android just took it away */ }
        throw new Hands.No("Pandesh may not read this phone's notifications. It is switched on in the app under \"What Pandesh may do on this phone\".");
    }
    private static Notification.Action answer(Notification n) {
        if (n.actions != null) for (Notification.Action a : n.actions) if (a.getRemoteInputs() != null && a.getRemoteInputs().length > 0 && a.getRemoteInputs()[0].getAllowFreeFormInput()) return a;
        return null;
    }
    /** Short and stable while the notification stands there; the real key names the chat partner. */
    private static String key(StatusBarNotification s) { return Integer.toHexString(s.getKey().hashCode()) + Long.toHexString(s.getPostTime() & 0xffffff); }
    private static String text(Bundle b, String k) { CharSequence s = b == null ? null : b.getCharSequence(k); return s == null ? "" : s.toString().trim(); }
    static String cut(String s, int most) { return s.length() > most ? s.substring(0, most) + "…" : s; }
    static String label(Context c, String pkg) { try { PackageManager p = c.getPackageManager(); return p.getApplicationLabel(p.getApplicationInfo(pkg, 0)).toString(); } catch (PackageManager.NameNotFoundException e) { return pkg; } }
}
