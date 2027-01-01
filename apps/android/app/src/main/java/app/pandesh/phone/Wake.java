package app.pandesh.phone;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.BatteryManager;
import android.os.Build;
import android.os.IBinder;
import android.os.SystemClock;
import android.provider.Settings;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayDeque;

/**
 * "Hey Pandesh". The phone itself only tells silence from a voice; the first seconds of a voice go to the person's own PC, which says whether they
 * were meant for it and keeps nothing. Off until it is switched on, and Android shows its microphone sign all the time it listens.
 */
public final class Wake extends Service {
    private static final int ID = 7, HEARD_ID = 8, RATE = 16_000, FRAME = RATE / 20; // 50 ms
    private static final int BEFORE = 8, LONGEST = 50, QUIET_END = 9; // frames: 0.4 s before the voice, 2.5 s at most, 0.45 s of quiet ends it
    private volatile Thread worker;

    static void start(Context c) {
        if (c.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED || new Store(c).wake().equals("off")) return;
        try { c.startForegroundService(new Intent(c, Wake.class)); } catch (RuntimeException e) { /* only while the app is in front; the next opening does it */ }
    }
    static void stop(Context c) { c.stopService(new Intent(c, Wake.class)); }
    @Override public IBinder onBind(Intent i) { return null; }

    @Override public int onStartCommand(Intent i, int flags, int id) {
        AlertService.channels(this);
        Notification n = new Notification.Builder(this, AlertService.LINE).setSmallIcon(R.drawable.talk).setContentTitle(getString(R.string.wake_on)).setOngoing(true)
            .setContentIntent(PendingIntent.getActivity(this, 4, new Intent(this, Abilities.class), PendingIntent.FLAG_IMMUTABLE)).build();
        try { if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE); else startForeground(ID, n); } catch (RuntimeException e) { stopSelf(); return START_NOT_STICKY; }
        if (worker == null) { Thread t = new Thread(this::listen, "wake"); worker = t; t.start(); }
        return START_NOT_STICKY; // Android lets nothing start the microphone from behind; the app does it when it is opened
    }
    @Override public void onDestroy() { Thread t = worker; worker = null; if (t != null) t.interrupt(); }

    private boolean alive() { return worker == Thread.currentThread(); }
    private boolean may() {
        // The page itself listens while it is open, and two cannot have the microphone.
        return !MainActivity.front && (!new Store(this).wake().equals("charging") || getSystemService(BatteryManager.class).isCharging());
    }

    private void listen() {
        while (alive()) {
            if (!may()) { SystemClock.sleep(2_000); continue; }
            AudioRecord mic;
            try { mic = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(FRAME * 8, AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT))); }
            catch (SecurityException | IllegalArgumentException e) { break; }
            try { if (mic.getState() == AudioRecord.STATE_INITIALIZED) { mic.startRecording(); hear(mic); } else SystemClock.sleep(5_000); }
            finally { mic.release(); }
        }
        if (alive()) stopSelf();
    }

    private void hear(AudioRecord mic) {
        Voice voice = new Voice();
        ArrayDeque<short[]> before = new ArrayDeque<>();
        int misses = 0, looked = 0;
        long rest = 0;
        while (alive()) {
            if (++looked % 40 == 0 && !may()) return;
            short[] f = new short[FRAME];
            if (mic.read(f, 0, FRAME) < FRAME) return;
            boolean loud = voice.loud(f);
            before.add(f); if (before.size() > BEFORE) before.poll();
            if (!loud || SystemClock.elapsedRealtime() < rest) continue;
            ArrayDeque<short[]> said = new ArrayDeque<>(before);
            for (int quiet = 0; said.size() < LONGEST + BEFORE && quiet < QUIET_END; ) { short[] g = new short[FRAME]; if (mic.read(g, 0, FRAME) < FRAME) return; said.add(g); quiet = voice.loud(g) ? 0 : quiet + 1; }
            before.clear();
            if (said.size() < BEFORE + QUIET_END + 6) continue; // a knock, a cough
            try {
                Pc pc = Pc.post(new Store(this), "/api/voice/wake", wav(said), "audio/wav");
                if (pc.status == 401 || pc.status == 404) { stopSelf(); return; }
                if (pc.status == 200 && pc.said.optBoolean("heard")) { heard(); misses = 0; rest = SystemClock.elapsedRealtime() + 8_000; continue; }
                // A television talks all evening: the longer nobody means Pandesh, the rarer it is asked about.
                misses++; rest = SystemClock.elapsedRealtime() + (misses > 30 ? 6_000 : misses > 10 ? 2_500 : 300);
            } catch (IOException e) { rest = SystemClock.elapsedRealtime() + 30_000; }
        }
    }

    private void heard() {
        Intent talk = Quick.intent(this, "talk");
        // Android lets an app come to the front by itself only with this right; without it an alert asks for a tap.
        if (Settings.canDrawOverlays(this) && !getSystemService(android.app.KeyguardManager.class).isKeyguardLocked()) { startActivity(talk); return; }
        getSystemService(NotificationManager.class).notify(HEARD_ID, new Notification.Builder(this, AlertService.ALERTS).setSmallIcon(R.drawable.talk).setContentTitle(getString(R.string.wake_heard)).setContentText(getString(R.string.wake_tap))
            .setContentIntent(PendingIntent.getActivity(this, 5, talk, PendingIntent.FLAG_IMMUTABLE)).setAutoCancel(true).setTimeoutAfter(20_000).build());
    }

    static byte[] wav(ArrayDeque<short[]> frames) {
        int bytes = frames.size() * FRAME * 2;
        ByteBuffer b = ByteBuffer.allocate(44 + bytes).order(ByteOrder.LITTLE_ENDIAN);
        b.put("RIFF".getBytes()).putInt(36 + bytes).put("WAVEfmt ".getBytes()).putInt(16).putShort((short) 1).putShort((short) 1).putInt(RATE).putInt(RATE * 2).putShort((short) 2).putShort((short) 16).put("data".getBytes()).putInt(bytes);
        for (short[] f : frames) for (short s : f) b.putShort(s);
        return b.array();
    }

    /** Louder than the room usually is. The room is learned all the time, quickly when it gets quieter and slowly when it gets louder. */
    static final class Voice {
        private double room = 150;
        boolean loud(short[] f) {
            double sum = 0;
            for (short s : f) sum += (double) s * s;
            double now = Math.sqrt(sum / f.length);
            boolean loud = now > Math.max(300, room * 3);
            room += (now - room) * (now < room ? 0.2 : loud ? 0.002 : 0.02);
            return loud;
        }
    }
}
