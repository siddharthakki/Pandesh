package app.pandesh.phone;

import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.SystemClock;
import java.io.IOException;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * One quiet line to the person's own PC: it asks "anything new?", the PC answers when there is something or after some seconds. No push service and no
 * other server sees an alert. Each alert has a number; the last one shown is kept, so none comes twice and none is lost while the line was down.
 * The same line says what the PC is working on, shown with a Stop button, and which question waits, shown with Yes and No.
 */
public final class AlertService extends Service {
    static final String LINE = "line", ALERTS = "alerts", WORK = "work";
    static final int LINE_ID = 1, LOST_ID = 2, QUESTION_ID = 4, SAID_ID = 5, LATER_ID = 6;
    private static final int WAIT_S = 50;
    /** A job shorter than this is over before a progress bar helps anybody. */
    private static final int WORTH_SHOWING_S = 8;
    private static final String ANSWER = "app.pandesh.phone.ANSWER", STOP = "app.pandesh.phone.STOP";

    private final Object bell = new Object();
    private volatile Thread worker;
    private ConnectivityManager.NetworkCallback watch;
    // Only the worker touches these.
    private String mark = "", job = "", question = "";
    private long jobSince;
    private boolean working, rang;

    static void start(Context c) {
        try { c.startForegroundService(new Intent(c, AlertService.class)); } catch (RuntimeException e) { /* Android allows no start right now; the next opening of the app does it */ }
    }
    static void stop(Context c) { c.stopService(new Intent(c, AlertService.class)); }

    @Override public IBinder onBind(Intent i) { return null; }

    static void channels(Context c) {
        NotificationManager n = c.getSystemService(NotificationManager.class);
        NotificationChannel line = new NotificationChannel(LINE, c.getString(R.string.line_channel), NotificationManager.IMPORTANCE_MIN);
        line.setShowBadge(false);
        n.createNotificationChannel(line);
        NotificationChannel work = new NotificationChannel(WORK, c.getString(R.string.work_channel), NotificationManager.IMPORTANCE_LOW);
        work.setShowBadge(false);
        n.createNotificationChannel(work);
        n.createNotificationChannel(new NotificationChannel(ALERTS, c.getString(R.string.alert_channel), NotificationManager.IMPORTANCE_HIGH));
    }

    @Override public void onCreate() {
        channels(this);
        watch = new ConnectivityManager.NetworkCallback() { @Override public void onAvailable(Network net) { synchronized (bell) { bell.notifyAll(); } } };
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(watch);
    }

    @Override public int onStartCommand(Intent i, int flags, int id) {
        // Android wants it at every start. A running job stays as it is shown.
        foreground(onLine == null ? quiet() : onLine);
        if (worker == null) { Thread t = new Thread(this::listen, "alerts"); worker = t; t.start(); }
        if (i != null && i.getAction() != null) act(i);
        return START_STICKY;
    }

    /** The one line every app that stays awake must show: "listening", or the job that runs. Two lines of the same app would be folded, and Stop with them. */
    private volatile Notification onLine;
    private Notification quiet() { return new Notification.Builder(this, LINE).setSmallIcon(R.drawable.note).setContentTitle(getString(R.string.line_on)).setContentIntent(open()).setOngoing(true).build(); }
    private synchronized void foreground(Notification n) {
        onLine = n;
        if (Build.VERSION.SDK_INT >= 34) startForeground(LINE_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE); else startForeground(LINE_ID, n);
    }
    private void noJob() { if (onLine != null && WORK.equals(onLine.getChannelId())) foreground(quiet()); }

    @Override public void onDestroy() {
        Thread t = worker; worker = null;
        if (t != null) t.interrupt();
        notes().cancel(QUESTION_ID);
        getSystemService(ConnectivityManager.class).unregisterNetworkCallback(watch);
    }

    private void listen() {
        Store store = new Store(this);
        long pause = 5_000;
        while (worker == Thread.currentThread() && store.alerts() && store.origin() != null) {
            try {
                int status = ask(store);
                if (status == 200) { pause = 5_000; Later.send(this, store); continue; }
                // The PC no longer knows this phone: asking on would change nothing, so it is said once and the line ends.
                if (status == 401) { store.alerts(false); show(LOST_ID, getString(R.string.lost_title), getString(R.string.lost_text)); break; }
            } catch (IOException | RuntimeException | JSONException e) { away(); /* PC off, no network, Tailscale off: again later */ }
            synchronized (bell) { try { bell.wait(pause); } catch (InterruptedException e) { break; } }
            pause = Math.min(pause * 2, 5 * 60_000);
        }
        if (worker == Thread.currentThread()) stopSelf();
    }

    private int ask(Store store) throws IOException, JSONException {
        // A job that is not shown yet is asked about again when it has run long enough to be worth showing.
        int wait = working && !job.isEmpty() && !shown() ? WORTH_SHOWING_S : WAIT_S;
        Pc pc = Pc.get(store, "/api/app/alerts?after=" + store.seen() + "&wait=" + wait + "&live=" + mark + "&can=" + can(store), wait + 20);
        if (pc.status != 200) return pc.status;
        // The PC counts from the start again after its list was lost: what it says now is the truth.
        long last = pc.said.getLong("last");
        JSONArray list = pc.said.getJSONArray("alerts");
        for (int i = 0; i < list.length(); i++) {
            JSONObject a = list.getJSONObject(i);
            // "Something needs your OK": the question itself takes its place as soon as it is known.
            if (a.optBoolean("asks")) { rang = true; show(QUESTION_ID, a.getString("title"), a.getString("body")); }
            else show(1000 + (int) (a.getLong("n") % 100_000), a.getString("title"), a.getString("body"));
        }
        if (last != store.seen()) store.seen(last);
        JSONObject live = pc.said.optJSONObject("live");
        if (live != null) live(live);
        JSONArray asks = pc.said.optJSONArray("asks");
        for (int i = 0; asks != null && i < asks.length(); i++) { JSONObject a = asks.getJSONObject(i); new Thread(() -> answer(store, a), "ask").start(); }
        Updates.heard(getApplicationContext(), store, pc.said.optString("apps"));
        return 200;
    }

    /** What is switched on, asked anew every time: the person may have switched it off in Android's own settings. */
    private String can(Store store) {
        // Switched on but no app picked yet counts as on: the phone then says itself what is missing, instead of "no access".
        return (NotesReader.on(this) ? "notes" : "") + (Hands.on(this) ? ",screen" : "");
    }
    private void answer(Store store, JSONObject a) {
        try {
            JSONObject out = new JSONObject().put("id", a.getString("id")), args = a.optJSONObject("args");
            try {
                String what = a.getString("what");
                out.put("result", what.equals("notes") ? NotesReader.list(this) : what.equals("reply") ? NotesReader.reply(this, args.getString("key"), args.getString("text")) : Hands.ask(this, what, args)).put("ok", true);
            } catch (Hands.No e) { out.put("ok", false).put("error", e.getMessage()); }
            catch (JSONException | RuntimeException e) { out.put("ok", false).put("error", "The app on the phone could not do that (" + e.getClass().getSimpleName() + ")."); }
            Pc.post(store, "/api/app/answer", out);
        } catch (IOException | JSONException e) { /* the PC says that the phone did not answer */ }
    }

    private boolean shown() { return SystemClock.elapsedRealtime() - jobSince >= WORTH_SHOWING_S * 1000L; }

    private void live(JSONObject live) throws JSONException {
        mark = live.getString("mark");
        working = live.optBoolean("running");
        String now = working ? live.optString("attemptId", "?") : "";
        if (!now.equals(job)) { job = now; jobSince = SystemClock.elapsedRealtime(); }
        JSONObject q = live.optJSONObject("decision");
        String id = q == null ? "" : q.getString("id");
        if (q != null) { if (!id.equals(question) || rang) ask(q, id); }
        else if (!question.isEmpty()) notes().cancel(QUESTION_ID);
        question = id; rang = false;
        // While it waits for an answer, the question is what matters.
        if (!working || q != null) { noJob(); return; }
        if (!shown()) return;
        int done = live.optInt("done"), total = live.optInt("total");
        String step = live.isNull("step") ? getString(R.string.work_text) : live.optString("step");
        foreground(new Notification.Builder(this, WORK).setSmallIcon(R.drawable.note).setContentTitle(getString(R.string.work_title, step)) // folded, only the title is left beside the bar
           .setSubText(total > 0 ? getString(R.string.work_steps, done, total) : null)
            .setProgress(Math.max(total, 1), done, total == 0).setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open())
            .addAction(action(R.string.stop, new Intent(STOP).putExtra("job", job), 0)).build());
    }

    /** It rings only when the PC sent an alert for it: somebody at the PC sees the question there. */
    private void ask(JSONObject q, String id) throws JSONException {
        String about = q.optString("about");
        Intent yes = new Intent(ANSWER).putExtra("id", id).putExtra("kind", q.getString("kind"));
        notes().notify(QUESTION_ID, new Notification.Builder(this, rang ? ALERTS : WORK).setSmallIcon(R.drawable.note).setContentTitle(q.getString("title") + "?").setContentText(about)
            .setStyle(new Notification.BigTextStyle().bigText(about)).setContentIntent(open()).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(new Notification.Builder(this, WORK).setSmallIcon(R.drawable.note).setContentTitle(getString(R.string.question)).build())
            .addAction(action(R.string.yes, new Intent(yes).putExtra("yes", true), 1)).addAction(action(R.string.no, new Intent(yes).putExtra("yes", false), 2)).build());
    }

    /** Yes, No and Stop need the phone unlocked: an alert lies open on the lock screen. */
    private Notification.Action action(int label, Intent i, int code) {
        Notification.Action.Builder b = new Notification.Action.Builder((Icon) null, getString(label),
            // The id is part of the address, so an old button never carries a newer answer.
            PendingIntent.getForegroundService(this, code, i.setClass(this, AlertService.class).setData(Uri.parse("pandesh-answer:" + i.getStringExtra("id") + i.getStringExtra("job"))), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        if (Build.VERSION.SDK_INT >= 31) b.setAuthenticationRequired(true);
        return b.build();
    }

    private void act(Intent i) {
        if (getSystemService(KeyguardManager.class).isDeviceLocked()) return;
        boolean stop = STOP.equals(i.getAction());
        if (stop) noJob(); else notes().cancel(QUESTION_ID);
        new Thread(() -> {
            String wrong = getString(R.string.not_sent);
            try {
                JSONObject body = stop ? new JSONObject().put("attemptId", i.getStringExtra("job"))
                    : new JSONObject().put("approvalId", i.getStringExtra("id")).put("kind", i.getStringExtra("kind")).put("resolution", i.getBooleanExtra("yes", false) ? "approved" : "rejected");
                Pc pc = Pc.post(new Store(this), stop ? "/api/cancel" : "/api/approval", body);
                if (pc.status == 200) return;
                wrong = pc.said.optString("error", wrong);
            } catch (IOException | JSONException e) { /* said below */ }
            show(SAID_ID, getString(R.string.not_done), wrong);
        }, "answer").start();
    }

    /** Out of reach, nothing that is shown about the PC is known to be true any more. */
    private void away() { mark = ""; job = ""; question = ""; working = false; noJob(); notes().cancel(QUESTION_ID); }

    private NotificationManager notes() { return getSystemService(NotificationManager.class); }
    private PendingIntent open() { return open(this); }
    static PendingIntent open(Context c) { return PendingIntent.getActivity(c, 0, new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE); }

    private void show(int id, String title, String text) {
        notes().notify(id, new Notification.Builder(this, ALERTS).setSmallIcon(R.drawable.note).setContentTitle(title).setContentText(text)
            .setStyle(new Notification.BigTextStyle().bigText(text)).setContentIntent(open()).setAutoCancel(true).build());
    }
}
