package app.pandesh.phone;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import java.io.IOException;
import java.text.DateFormat;
import java.util.Date;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Messages written while the PC did not answer. They go when it is back: over the alerts' line, when the app is opened, or by Android's own job below.
 * Each has an id the PC knows it by, so one that was sent but not confirmed is not done twice. After a day a message is no longer sent by itself.
 */
public final class Later extends JobService {
    private static final int JOB = 1, MOST = 20;
    private static final long DAY_MS = 24 * 3600_000L, WORTH_SAYING_MS = 10 * 60_000L;
    private static final Object turn = new Object();

    static synchronized void add(Context c, String text) {
        Store store = new Store(c);
        try {
            JSONArray list = new JSONArray(store.later());
            if (list.length() >= MOST) list.remove(0);
            store.later(list.put(new JSONObject().put("id", "later-" + UUID.randomUUID()).put("text", text).put("at", System.currentTimeMillis())).toString());
        } catch (JSONException e) { store.later("[]"); }
        plan(c);
    }
    static int waiting(Store store) { try { return new JSONArray(store.later()).length(); } catch (JSONException e) { return 0; } }

    /** Not on the main thread. True when nothing waits any more. */
    static boolean send(Context c, Store store) {
        synchronized (turn) {
            while (waiting(store) > 0) {
                try {
                    JSONObject m = new JSONArray(store.later()).getJSONObject(0);
                    long at = m.getLong("at"), age = System.currentTimeMillis() - at;
                    String text = m.getString("text");
                    if (age > DAY_MS) { drop(store, m); tell(c, c.getString(R.string.later_old), text); continue; }
                    // "in ten minutes" means ten minutes from when it was written.
                    if (age > WORTH_SAYING_MS) text += "\n\n" + c.getString(R.string.later_written, DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(new Date(at)));
                    Pc pc = Pc.post(store, "/api/submit", new JSONObject().put("text", text).put("clientMessageId", m.getString("id")).put("later", true));
                    if (pc.status == 200) { drop(store, m); tell(c, c.getString(R.string.later_sent), m.getString("text")); continue; }
                    if (pc.status == 400 || pc.status == 413) { drop(store, m); tell(c, c.getString(R.string.not_done), pc.said.optString("error", text)); continue; }
                    return false;
                } catch (IOException e) { return false; } catch (JSONException e) { store.later("[]"); return true; }
            }
            return true;
        }
    }

    private static synchronized void drop(Store store, JSONObject m) throws JSONException {
        JSONArray list = new JSONArray(store.later()), left = new JSONArray();
        for (int i = 0; i < list.length(); i++) if (!list.getJSONObject(i).getString("id").equals(m.getString("id"))) left.put(list.get(i));
        store.later(left.toString());
    }

    private static void tell(Context c, String title, String text) {
        AlertService.channels(c);
        c.getSystemService(NotificationManager.class).notify(AlertService.LATER_ID, new Notification.Builder(c, AlertService.WORK).setSmallIcon(R.drawable.note).setContentTitle(title).setContentText(text)
            .setStyle(new Notification.BigTextStyle().bigText(text)).setContentIntent(AlertService.open(c)).setAutoCancel(true).build());
    }

    static void plan(Context c) {
        c.getSystemService(JobScheduler.class).schedule(new JobInfo.Builder(JOB, new ComponentName(c, Later.class)).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setMinimumLatency(60_000).setBackoffCriteria(5 * 60_000, JobInfo.BACKOFF_POLICY_LINEAR).build());
    }

    @Override public boolean onStartJob(JobParameters p) {
        new Thread(() -> jobFinished(p, !send(this, new Store(this))), "later").start();
        return true;
    }
    @Override public boolean onStopJob(JobParameters p) { return true; }
}
