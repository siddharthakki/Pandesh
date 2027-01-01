package app.pandesh.phone;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.app.StatusBarManager;
import android.appwidget.AppWidgetManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/**
 * The page the PC serves to its phones, in an app of its own. What the page can do (chats, live voice, files, yes and no) stays in the page and comes
 * with every Pandesh build. The app adds what a page cannot: alerts without a push service, and "Share" from every other app.
 */
public final class MainActivity extends Activity {
    private static final int ASK_MIC = 1, ASK_NOTES = 2, PICK_FILE = 3, TAKE_PHOTO = 4;

    /** The page may be listening now, so Wake leaves it the microphone. */
    static volatile boolean front;

    private FrameLayout root;
    private WebView web;
    private View cover;
    private Store store;
    private Bridge bridge;
    private PermissionRequest micFor;
    private ValueCallback<Uri[]> filesFor;
    private boolean failed, bill;

    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); out.putBoolean("bill", bill); }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        bill = saved != null && saved.getBoolean("bill"); // the camera may have pushed this window out of memory
        store = new Store(this);
        bridge = new Bridge(this, store);
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.ground));
        root.setOnApplyWindowInsetsListener((v, in) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            }
            v.setPadding(in.getSystemWindowInsetLeft(), in.getSystemWindowInsetTop(), in.getSystemWindowInsetRight(), in.getSystemWindowInsetBottom());
            return in.consumeSystemWindowInsets();
        });
        setContentView(root);
        makeWeb();
        if (saved == null) take(getIntent());
        if (store.origin() == null) showConnect(null); else { web.loadUrl(store.origin() + "/"); }
        if (store.alerts()) AlertService.start(this);
    }

    @Override protected void onNewIntent(Intent intent) { super.onNewIntent(intent); setIntent(intent); take(intent); }

    /** What another app or the browser handed over. */
    private void take(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction(), way = Quick.way(intent);
        if (way != null) { go(way); return; }
        if (Intent.ACTION_VIEW.equals(action) && intent.getData() != null && "pandesh".equals(intent.getData().getScheme())) {
            String u = intent.getData().getQueryParameter("u"), code = intent.getData().getQueryParameter("pair");
            askToConnect(code == null ? u : u + "/?pair=" + code);
        } else if (Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            bridge.share(intent);
            if (store.origin() != null) tellPage();
        }
    }

    /** One of the quick buttons. The page does the talking and typing; the camera is the phone's own. */
    private void go(String way) {
        if (store.origin() == null) return;
        if (way.equals("ask")) { Assist.Question q = Assist.take(); if (q != null) { bridge.ask(q); tellPage(); } return; }
        bill = way.equals("bill");
        if (!way.equals("photo") && !bill) { bridge.go(way); web.evaluateJavascript("window.dispatchEvent(new Event('pandesh-go'))", null); return; }
        Photos.file(this).delete();
        try {
            startActivityForResult(new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, Photos.uri(this))
                .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION), TAKE_PHOTO);
        } catch (ActivityNotFoundException e) { Toast.makeText(this, R.string.no_app, Toast.LENGTH_SHORT).show(); }
    }
    void add(String what) {
        if (what.equals("abilities")) { startActivity(new Intent(this, Abilities.class)); return; }
        boolean asked = false;
        if (what.equals("widget")) { AppWidgetManager m = getSystemService(AppWidgetManager.class); asked = m.isRequestPinAppWidgetSupported() && m.requestPinAppWidget(new ComponentName(this, Quick.class), null, null); }
        if (what.equals("tile") && Build.VERSION.SDK_INT >= 33) {
            getSystemService(StatusBarManager.class).requestAddTileService(new ComponentName(this, TalkTile.class), getString(R.string.talk_tile), Icon.createWithResource(this, R.drawable.talk), getMainExecutor(), r -> { });
            asked = true;
        }
        if (!asked) Toast.makeText(this, what.equals("widget") ? R.string.widget_how : R.string.tile_how, Toast.LENGTH_LONG).show();
    }
    /** Android opens the keyboard for a page only after a tap in it; a quick button was that tap. */
    void keyboard() { web.requestFocus(); getSystemService(InputMethodManager.class).showSoftInput(web, InputMethodManager.SHOW_IMPLICIT); }

    /** Any page can open pandesh://, so nothing is connected without a yes that names the address. */
    private void askToConnect(String link) {
        Address a = Address.parse(link);
        if (a.origin == null) { Toast.makeText(this, a.problem, Toast.LENGTH_LONG).show(); return; }
        if (a.origin.equals(store.origin()) && a.code == null) return;
        new AlertDialog.Builder(this).setTitle(R.string.connect_title).setMessage(getString(R.string.connect_ask, a.origin))
            .setPositiveButton(R.string.connect, (d, w) -> connect(a)).setNegativeButton(R.string.cancel, null).show();
    }

    private void connect(Address a) {
        if (!a.origin.equals(store.origin())) { AlertService.stop(this); store.connect(a.origin); CookieManager.getInstance().removeAllCookies(null); }
        uncover();
        web.clearHistory();
        web.loadUrl(a.origin + (a.code == null ? "/" : "/?pair=" + a.code));
    }

    private void makeWeb() {
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.ground));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false); // an answer is read aloud when it is there, not at the next tap
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSupportMultipleWindows(false);
        s.setUserAgentString(s.getUserAgentString() + " PandeshApp/" + Bridge.VERSION);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.addJavascriptInterface(bridge, "PandeshApp");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                if (Address.same(store.origin(), r.getUrl().toString())) return false;
                // Only the PC's own pages run in here, where the app's extras are; everything else belongs in the browser.
                String scheme = String.valueOf(r.getUrl().getScheme());
                if (r.isForMainFrame() && (scheme.equals("https") || scheme.equals("http") || scheme.equals("mailto") || scheme.equals("tel") || scheme.equals("geo"))) openOutside(r.getUrl());
                return true;
            }
            @Override public void onPageStarted(WebView v, String url, Bitmap icon) { failed = false; }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) { if (r.isForMainFrame()) { failed = true; showAway(); } }
            @Override public void onPageFinished(WebView v, String url) {
                if (failed || !Address.same(store.origin(), url)) return;
                uncover();
                CookieManager.getInstance().flush();
                if (Later.waiting(store) > 0) new Thread(() -> Later.send(getApplicationContext(), store), "later").start();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest r) {
                boolean mic = false;
                for (String x : r.getResources()) mic |= PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(x);
                if (!mic || !Address.same(store.origin(), r.getOrigin().toString())) { r.deny(); return; }
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) { r.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE}); return; }
                if (micFor != null) micFor.deny();
                micFor = r;
                requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, ASK_MIC);
            }
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> done, FileChooserParams p) {
                if (filesFor != null) filesFor.onReceiveValue(null);
                filesFor = done;
                try { startActivityForResult(p.createIntent().putExtra(Intent.EXTRA_ALLOW_MULTIPLE, p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE), PICK_FILE); }
                catch (ActivityNotFoundException e) { filesFor = null; return false; }
                return true;
            }
        });
        web.setDownloadListener((url, agent, disposition, type, size) -> {
            if (!Address.same(store.origin(), url)) { openOutside(Uri.parse(url)); return; }
            String name = URLUtil.guessFileName(url, disposition, type);
            DownloadManager.Request r = new DownloadManager.Request(Uri.parse(url)).setMimeType(type).setTitle(name)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .addRequestHeader("Cookie", String.valueOf(CookieManager.getInstance().getCookie(url)));
            if (Build.VERSION.SDK_INT >= 29) r.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
            getSystemService(DownloadManager.class).enqueue(r);
            Toast.makeText(this, getString(R.string.saving, name), Toast.LENGTH_SHORT).show();
        });
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
    }

    private void openOutside(Uri u) {
        try { startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE)); }
        catch (ActivityNotFoundException e) { Toast.makeText(this, R.string.no_app, Toast.LENGTH_SHORT).show(); }
    }

    /** The page asks for what was shared when it starts; an open page is told. */
    private void tellPage() { web.evaluateJavascript("window.dispatchEvent(new Event('pandesh-shared'))", null); }

    // Alerts: what the page's switch asks for.
    void wantAlerts(boolean on) {
        if (!on) { store.alerts(false); AlertService.stop(this); return; }
        store.alerts(true);
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, ASK_NOTES);
        else alertsAllowed();
    }
    private void alertsAllowed() {
        AlertService.start(this);
        // Without this Android cuts the line while the phone lies still, and a reminder would come hours late.
        if (!getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(getPackageName()))
            try { startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))); } catch (ActivityNotFoundException ignored) { /* then as Android allows */ }
        web.evaluateJavascript("window.dispatchEvent(new Event('pandesh-alerts'))", null);
    }

    @Override public void onRequestPermissionsResult(int what, String[] names, int[] given) {
        boolean yes = given.length > 0 && given[0] == PackageManager.PERMISSION_GRANTED;
        if (what == ASK_MIC && micFor != null) { if (yes) micFor.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE}); else micFor.deny(); micFor = null; }
        if (what == ASK_NOTES) { if (yes) alertsAllowed(); else { store.alerts(false); web.evaluateJavascript("window.dispatchEvent(new Event('pandesh-alerts'))", null); } }
    }

    @Override protected void onActivityResult(int what, int result, Intent data) {
        // Some cameras answer "cancelled" although they wrote the picture, so the file decides.
        if (what == TAKE_PHOTO) { if (Photos.file(this).length() > 0) { bridge.photo(bill ? getString(R.string.bill_words) : null); tellPage(); } return; }
        if (what != PICK_FILE || filesFor == null) return;
        Uri[] picked = null;
        if (result == RESULT_OK && data != null) {
            ClipData c = data.getClipData();
            if (c != null) { picked = new Uri[c.getItemCount()]; for (int i = 0; i < picked.length; i++) picked[i] = c.getItemAt(i).getUri(); }
            else if (data.getData() != null) picked = new Uri[] {data.getData()};
        }
        filesFor.onReceiveValue(picked);
        filesFor = null;
    }

    @SuppressWarnings("deprecation") // the newer way needs a library; the system still calls this one
    @Override public void onBackPressed() { if (cover == null && web.canGoBack()) web.goBack(); else super.onBackPressed(); }

    @Override protected void onStart() { super.onStart(); front = true; Wake.start(this); }
    @Override protected void onStop() { front = false; super.onStop(); }
    @Override protected void onResume() { super.onResume(); web.onResume(); if (failed && store.origin() != null) web.loadUrl(store.origin() + "/"); }
    @Override protected void onPause() { CookieManager.getInstance().flush(); super.onPause(); }
    @Override protected void onDestroy() { root.removeView(web); web.destroy(); super.onDestroy(); }

    // The two screens of the app itself.
    private void uncover() { if (cover != null) { root.removeView(cover); cover = null; } }

    private LinearLayout card(String title, String text) {
        uncover();
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        l.setGravity(Gravity.CENTER);
        l.setBackgroundColor(getColor(R.color.ground));
        int p = dp(28);
        l.setPadding(p, p, p, p);
        ImageView panda = new ImageView(this);
        panda.setImageResource(R.drawable.panda);
        l.addView(panda, new LinearLayout.LayoutParams(dp(112), dp(112)));
        l.addView(text(title, 24, Color.WHITE));
        l.addView(text(text, 16, getColor(R.color.quiet)));
        cover = l;
        root.addView(l, new FrameLayout.LayoutParams(-1, -1));
        return l;
    }
    private TextView text(String s, int size, int color) {
        TextView t = new TextView(this);
        t.setText(s); t.setTextSize(size); t.setTextColor(color); t.setGravity(Gravity.CENTER); t.setPadding(0, dp(12), 0, 0);
        return t;
    }
    private Button button(LinearLayout l, int label, Runnable action) {
        Button b = new Button(this);
        b.setText(label); b.setAllCaps(false); b.setTextSize(17); b.setMinHeight(dp(52));
        b.setOnClickListener(v -> action.run());
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.topMargin = dp(14);
        l.addView(b, lp);
        return b;
    }

    private void showConnect(String problem) {
        LinearLayout l = card(getString(R.string.connect_title), getString(R.string.connect_how));
        EditText where = new EditText(this);
        where.setHint(R.string.address_hint);
        where.setTextColor(Color.WHITE);
        where.setHintTextColor(getColor(R.color.quiet));
        where.setSingleLine();
        where.setInputType(EditorInfo.TYPE_CLASS_TEXT | EditorInfo.TYPE_TEXT_VARIATION_URI);
        where.setImeOptions(EditorInfo.IME_ACTION_GO);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.topMargin = dp(20);
        l.addView(where, lp);
        TextView wrong = text(problem == null ? "" : problem, 15, getColor(R.color.warn));
        Runnable go = () -> { Address a = Address.parse(where.getText().toString()); if (a.origin == null) wrong.setText(a.problem); else connect(a); };
        where.setOnEditorActionListener((v, id, e) -> { go.run(); return true; });
        button(l, R.string.connect, go);
        l.addView(wrong);
    }

    private void showAway() {
        String origin = store.origin();
        if (origin == null) { showConnect(null); return; }
        LinearLayout l = card(getString(R.string.away_title), getString(Address.needsTailscale(origin) ? R.string.away_tailscale : R.string.away_plain));
        EditText note = new EditText(this);
        note.setHint(R.string.later_hint);
        note.setTextColor(Color.WHITE);
        note.setHintTextColor(getColor(R.color.quiet));
        note.setInputType(EditorInfo.TYPE_CLASS_TEXT | EditorInfo.TYPE_TEXT_FLAG_MULTI_LINE | EditorInfo.TYPE_TEXT_FLAG_CAP_SENTENCES);
        note.setMaxLines(6);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
        lp.topMargin = dp(20);
        l.addView(note, lp);
        TextView waits = text(waiting(), 15, getColor(R.color.quiet));
        button(l, R.string.later_send, () -> {
            String s = note.getText().toString().trim();
            if (s.isEmpty()) return;
            Later.add(this, s); note.setText(""); waits.setText(waiting());
        });
        l.addView(waits);
        button(l, R.string.again, () -> web.loadUrl(store.origin() + "/"));
        button(l, R.string.other_pc, () -> showConnect(null));
    }

    private String waiting() { int n = Later.waiting(store); return n == 0 ? "" : getResources().getQuantityString(R.plurals.later_waits, n, n); }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
}
