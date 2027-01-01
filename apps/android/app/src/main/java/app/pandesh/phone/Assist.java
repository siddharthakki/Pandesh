package app.pandesh.phone;

import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.Bundle;
import android.service.voice.VoiceInteractionService;
import android.service.voice.VoiceInteractionSession;
import android.service.voice.VoiceInteractionSessionService;
import android.speech.RecognitionService;
import android.speech.SpeechRecognizer;
import android.view.LayoutInflater;
import android.view.View;
import android.view.WindowInsets;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import android.widget.TextView;
import java.io.FileOutputStream;
import java.io.IOException;

/**
 * Pandesh as the phone's assistant: holding the power button (or the corner swipe) opens a small panel over whatever is on the screen. Android hands
 * over a picture of that screen at this moment and at no other; it goes to the PC only with a question the person sends about it.
 */
public final class Assist extends VoiceInteractionService {
    /** What the panel hands to the main screen, inside this app only: another app can open that screen, but not fill this in. */
    static final class Question { final String text; final boolean picture; Question(String text, boolean picture) { this.text = text; this.picture = picture; } }
    private static Question asked;
    static synchronized Question take() { Question q = asked; asked = null; return q; }
    private static synchronized void put(Question q) { asked = q; }

    static boolean on(Context c) {
        String now = android.provider.Settings.Secure.getString(c.getContentResolver(), "assistant");
        return now != null && now.startsWith(c.getPackageName() + "/");
    }

    public static final class Sessions extends VoiceInteractionSessionService {
        @Override public VoiceInteractionSession onNewSession(Bundle args) { return new Panel(this); }
    }

    static final class Panel extends VoiceInteractionSession {
        private EditText words;
        private TextView note;
        private boolean picture;
        Panel(Context c) { super(c); }

        @Override public View onCreateContentView() {
            View v = LayoutInflater.from(getContext()).inflate(R.layout.assist, null);
            words = v.findViewById(R.id.words); note = v.findViewById(R.id.note);
            // Only below: the panel never reaches the status bar, and Android's own way would leave an empty strip for it.
            v.findViewById(R.id.panel).setOnApplyWindowInsetsListener((p, in) -> {
                p.setPadding(0, 0, 0, Build.VERSION.SDK_INT >= 30 ? in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime()).bottom : in.getSystemWindowInsetBottom());
                return in;
            });
            v.findViewById(R.id.outside).setOnClickListener(x -> hide());
            v.findViewById(R.id.talk).setOnClickListener(x -> { startAssistantActivity(Quick.intent(getContext(), "talk")); hide(); });
            v.findViewById(R.id.send).setOnClickListener(x -> send());
            words.setOnEditorActionListener((t, id, e) -> { if (id == EditorInfo.IME_ACTION_SEND) send(); return true; });
            return v;
        }
        @Override public void onShow(Bundle args, int flags) {
            super.onShow(args, flags);
            picture = false; words.setText("");
            note.setText(new Store(getContext()).origin() == null ? R.string.assist_connect : R.string.assist_note);
        }
        @Override public void onHandleScreenshot(Bitmap b) {
            if (b == null) { note.setText(R.string.assist_hidden); return; }
            try (FileOutputStream out = new FileOutputStream(Photos.file(getContext()))) { b.compress(Bitmap.CompressFormat.JPEG, 88, out); picture = true; } catch (IOException e) { note.setText(R.string.assist_hidden); }
        }
        private void send() {
            String s = words.getText().toString().trim();
            if (s.isEmpty()) return;
            put(new Question(s, picture));
            startAssistantActivity(Quick.intent(getContext(), "ask"));
            hide();
        }
    }

    /** Android takes an assistant only with a speech recogniser of its own. Pandesh listens on its page; this one says that it cannot. */
    public static final class NoRecogniser extends RecognitionService {
        @Override protected void onStartListening(Intent i, Callback c) { try { c.error(SpeechRecognizer.ERROR_CLIENT); } catch (android.os.RemoteException e) { /* nobody waits */ } }
        @Override protected void onCancel(Callback c) { }
        @Override protected void onStopListening(Callback c) { }
    }
}
