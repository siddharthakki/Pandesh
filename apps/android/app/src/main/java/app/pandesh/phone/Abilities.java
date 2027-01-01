package app.pandesh.phone;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Set;
import java.util.TreeMap;
import org.json.JSONObject;

/** "What Pandesh may do on this phone": five things, all off at first, each with what it means and the way to switch it. */
public final class Abilities extends Activity {
    private static final int ASK_MIC = 1;
    private LinearLayout list;
    private Store store;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        store = new Store(this);
        ScrollView s = new ScrollView(this);
        s.setBackgroundColor(getColor(R.color.ground));
        list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        list.setPadding(dp(20), dp(12), dp(20), dp(32));
        s.addView(list);
        s.setOnApplyWindowInsetsListener((v, in) -> {
            if (Build.VERSION.SDK_INT >= 30) { android.graphics.Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()); v.setPadding(i.left, i.top, i.right, i.bottom); }
            else v.setPadding(in.getSystemWindowInsetLeft(), in.getSystemWindowInsetTop(), in.getSystemWindowInsetRight(), in.getSystemWindowInsetBottom());
            return in;
        });
        setContentView(s);
    }
    /** The person comes back from Android's settings: what is on now is shown anew. */
    @Override protected void onResume() { super.onResume(); show(); }

    private void show() {
        list.removeAllViews();
        text(getString(R.string.can_title), 24, getColor(android.R.color.white), 8);
        text(getString(R.string.can_intro), 15, getColor(R.color.quiet), 6);
        part(R.string.can_assist, R.string.can_assist_text, Assist.on(this), v -> open(new Intent(Settings.ACTION_VOICE_INPUT_SETTINGS)));
        boolean notes = NotesReader.on(this), hands = Hands.on(this);
        part(R.string.can_notes, R.string.can_notes_text, notes, v -> open(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)));
        part(R.string.can_hands, R.string.can_hands_text, hands, v -> open(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)));
        int n = store.apps().size();
        button(n == 0 ? getString(R.string.can_pick) : getResources().getQuantityString(R.plurals.can_picked, n, n), v -> pick());
        if (Build.VERSION.SDK_INT >= 33 && !(notes && hands)) {
            text(getString(R.string.can_restricted), 14, getColor(R.color.quiet), 10);
            button(getString(R.string.can_info), v -> open(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()))));
        }
        String wake = store.wake();
        part(R.string.can_wake, R.string.can_wake_text, !wake.equals("off"), v -> wake());
        if (!wake.equals("off") && !Settings.canDrawOverlays(this)) button(getString(R.string.can_front), v -> open(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName()))));
        part(R.string.can_up, R.string.can_up_text, getPackageManager().canRequestPackageInstalls(), v -> open(Updates.allow(this)));
        JSONObject open = store.updates();
        for (Iterator<String> i = open.keys(); i.hasNext(); ) {
            JSONObject u = open.optJSONObject(i.next());
            if (u != null) button(getString(R.string.up_install, u.optString("name"), u.optString("version")), v -> open(new Intent(this, UpdateNow.class).setData(Uri.fromParts("package", u.optString("package"), null))));
        }
        if (!store.alerts() && (notes || hands)) text(getString(R.string.can_line), 15, getColor(R.color.warn), 18);
    }

    private void part(int title, int text, boolean on, View.OnClickListener go) {
        text(getString(title), 19, getColor(android.R.color.white), 26);
        text(getString(text), 15, getColor(R.color.quiet), 4);
        button(getString(on ? R.string.can_on : R.string.can_off), go);
    }
    private void text(String s, int size, int color, int above) {
        TextView t = new TextView(this);
        t.setText(s); t.setTextSize(size); t.setTextColor(color); t.setPadding(0, dp(above), 0, 0);
        list.addView(t);
    }
    private void button(String s, View.OnClickListener go) {
        Button b = new Button(this);
        b.setText(s); b.setAllCaps(false); b.setTextSize(16); b.setMinHeight(dp(50)); b.setBackgroundResource(R.drawable.widget_button); b.setTextColor(getColor(android.R.color.white));
        b.setOnClickListener(go);
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, -2);
        p.topMargin = dp(10);
        list.addView(b, p);
    }

    private void open(Intent i) { try { startActivity(i); } catch (ActivityNotFoundException e) { Toast.makeText(this, R.string.no_app, Toast.LENGTH_SHORT).show(); } }

    /** One by one, never "all": an app that is not ticked is not looked at either. */
    private void pick() {
        TreeMap<String, String> all = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
        for (ResolveInfo r : Hands.launchable(this)) if (!Hands.NEVER.matcher(r.activityInfo.packageName).find()) all.put(r.loadLabel(getPackageManager()).toString(), r.activityInfo.packageName);
        List<String> names = new ArrayList<>(all.keySet());
        Set<String> mine = new HashSet<>(store.apps());
        boolean[] ticked = new boolean[names.size()];
        for (int i = 0; i < ticked.length; i++) ticked[i] = mine.contains(all.get(names.get(i)));
        new AlertDialog.Builder(this).setTitle(R.string.can_pick).setMultiChoiceItems(names.toArray(new String[0]), ticked, (d, i, on) -> { if (on) mine.add(all.get(names.get(i))); else mine.remove(all.get(names.get(i))); })
            .setPositiveButton(R.string.save, (d, w) -> { store.apps(mine); show(); }).setNegativeButton(R.string.cancel, null).show();
    }

    private void wake() {
        String[] ways = {"off", "charging", "always"};
        new AlertDialog.Builder(this).setTitle(R.string.can_wake).setSingleChoiceItems(R.array.wake_ways, java.util.Arrays.asList(ways).indexOf(store.wake()), (d, i) -> {
            store.wake(ways[i]); d.dismiss();
            if (i == 0) Wake.stop(this);
            else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, ASK_MIC);
            else Wake.start(this);
            show();
        }).setNegativeButton(R.string.cancel, null).show();
    }
    @Override public void onRequestPermissionsResult(int what, String[] names, int[] given) {
        if (given.length > 0 && given[0] == PackageManager.PERMISSION_GRANTED) Wake.start(this); else store.wake("off");
        show();
    }
    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
}
