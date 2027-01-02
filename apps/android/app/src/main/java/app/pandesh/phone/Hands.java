package app.pandesh.phone;

import android.accessibilityservice.AccessibilityService;
import android.app.KeyguardManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ResolveInfo;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.Gravity;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction;
import android.view.accessibility.AccessibilityWindowInfo;
import android.widget.Button;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Pandesh's eyes and hands in the apps the person picked. It does nothing by itself: only what the chat asks for, one request at a time, with a bar on
 * the screen that says so and stops it. The rules stand here as well as on the PC, so nothing that is asked can go around them:
 * only picked apps; never the phone's settings, installers or password apps; never a password field; and a tap that sends, pays, buys, deletes or
 * signs in only when it comes as the one the person said yes to.
 */
public final class Hands extends AccessibilityService {
    /** Why something was not done, in words the chat can pass on. */
    static final class No extends Exception { No(String why) { super(why); } }

    private static volatile Hands here;
    private static final int MOST_LINES = 120;
    private static final long SETTLE_MS = 700;

    /** The same words as on the PC (SENDING_TARGET in operatorCapability.ts). */
    static final Pattern SENDS = Pattern.compile("(?<![\\p{L}\\p{N}])(?:send|submit|buy|purchase|pay|order|checkout|check out|delete|remove|erase|discard|post|publish|confirm|sign ?in|log ?in|sign ?up|install|uninstall|transfer|share|upload|reply|forward|call|accept|agree|book|subscribe|absenden|senden|kaufen|bezahlen|zahlen|bestellen|buchen|abonnieren|anrufen|akzeptieren|zustimmen|l(?:ö|oe)schen|entfernen|ver(?:ö|oe)ffentlichen|best(?:ä|ae)tigen|anmelden|installieren|(?:ü|ue)berweisen|teilen|hochladen|antworten|weiterleiten)(?![\\p{L}\\p{N}])", Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    /** Never, whatever was picked: where a tap changes the phone itself or what is installed, and where passwords lie. */
    static final Pattern NEVER = Pattern.compile("(?i)(?:^com\\.android\\.(?:settings|systemui|permissioncontroller|packageinstaller|vending)|^com\\.google\\.android\\.(?:permissioncontroller|packageinstaller|gms|apps\\.authenticator)|password|keepass|bitwarden|1password|onepassword|lastpass|dashlane|authenticator|authy|\\btan\\b|pushtan|securego|^app\\.pandesh\\.phone$)");
    private static final Pattern SEARCHES = Pattern.compile("(?i)search|such|find|url|address bar|adress");

    private final Handler main = new Handler(Looper.getMainLooper());
    private final List<AccessibilityNodeInfo> seen = new ArrayList<>();
    private String seenIn = "";
    private volatile boolean stopped;
    private Button bar;

    static boolean on(Context c) {
        String all = Settings.Secure.getString(c.getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
        return all != null && all.contains(new ComponentName(c, Hands.class).flattenToString());
    }
    @Override protected void onServiceConnected() { here = this; }
    @Override public boolean onUnbind(Intent i) { here = null; return super.onUnbind(i); }
    @Override public void onAccessibilityEvent(AccessibilityEvent e) { /* it looks when it is asked, and never listens */ }
    @Override public void onInterrupt() { stopped = true; }

    /** The names of the apps one can open here, and which of them the person picked. Nothing of what is in them. */
    private static JSONObject apps(Context c) throws JSONException {
        Set<String> mine = new Store(c).apps(), names = new java.util.TreeSet<>(String.CASE_INSENSITIVE_ORDER), may = new java.util.TreeSet<>(String.CASE_INSENSITIVE_ORDER);
        for (ResolveInfo r : launchable(c)) { String l = r.loadLabel(c.getPackageManager()).toString(); names.add(NotesReader.cut(l, 60)); if (mine.contains(r.activityInfo.packageName)) may.add(NotesReader.cut(l, 60)); }
        return new JSONObject().put("apps", new org.json.JSONArray(names)).put("allowed", new org.json.JSONArray(may));
    }

    /** One request of the chat. Not on the main thread, and only one at a time. */
    static JSONObject ask(Context c, String what, JSONObject args) throws No, JSONException {
        if (what.equals("apps")) return apps(c);
        Hands h = here;
        if (h == null) throw new No("Pandesh may not use this phone's apps. It is switched on in the app under \"What Pandesh may do on this phone\".");
        if (c.getSystemService(KeyguardManager.class).isKeyguardLocked()) throw new No("The phone is locked. It has to be unlocked first.");
        synchronized (Hands.class) {
            h.stopped = false; h.bar(true);
            try {
                switch (what) {
                    case "look": return h.look(null, null);
                    case "act": return h.act(args.getJSONArray("steps"));
                    case "name": return h.name(args.getString("on"));
                    case "send": return h.send(args.getString("on"), args.optString("app"));
                    default: throw new No("This app does not know \"" + what + "\" yet. Update it from your PC.");
                }
            } finally { h.bar(false); }
        }
    }

    // ---- looking

    private AccessibilityNodeInfo root() throws No {
        AccessibilityNodeInfo r = null;
        for (int i = 0; i < 10 && r == null; i++) { r = front(); if (r == null) pause(200); }
        if (r == null) throw new No("There is nothing readable on the screen.");
        String pkg = String.valueOf(r.getPackageName());
        if (home().contains(pkg)) return r;
        if (NEVER.matcher(pkg).find()) throw new No("\"" + NotesReader.label(this, pkg) + "\" is open. Pandesh never works there.");
        if (!new Store(this).apps().contains(pkg)) throw new No("\"" + NotesReader.label(this, pkg) + "\" is open, and Pandesh may not use it. The apps are picked in the Pandesh app under \"What Pandesh may do on this phone\". Allowed now: " + allowed() + ".");
        return r;
    }
    /** The app in front. A keyboard or this app's own bar is not it. */
    private AccessibilityNodeInfo front() {
        for (AccessibilityWindowInfo w : getWindows()) if (w.getType() == AccessibilityWindowInfo.TYPE_APPLICATION && w.isActive() && w.getRoot() != null) return w.getRoot();
        for (AccessibilityWindowInfo w : getWindows()) if (w.getType() == AccessibilityWindowInfo.TYPE_APPLICATION && w.getRoot() != null) return w.getRoot();
        return getRootInActiveWindow();
    }

    private JSONObject look(List<String> done, String why) throws No, JSONException {
        AccessibilityNodeInfo r = root();
        seen.clear(); seenIn = String.valueOf(r.getPackageName());
        List<String> lines = new ArrayList<>();
        boolean onHome = home().contains(seenIn);
        // The home screen shows widgets with mails and dates of apps that were not picked.
        if (!onHome) walk(r, lines, 0);
        // An app that just opened shows nothing for a moment.
        for (int i = 0; i < 6 && !onHome && lines.isEmpty(); i++) { pause(500); r = root(); seen.clear(); walk(r, lines, 0); }
        JSONObject out = new JSONObject().put("app", onHome ? "the home screen" : NotesReader.label(this, seenIn)).put("lines", new JSONArray(lines.subList(0, Math.min(lines.size(), MOST_LINES))));
        if (lines.size() > MOST_LINES) out.put("more", lines.size() - MOST_LINES);
        if (done != null) out.put("done", new JSONArray(done));
        if (why != null) out.put("stopped", why);
        return out;
    }

    private void walk(AccessibilityNodeInfo n, List<String> lines, int deep) {
        if (n == null || deep > 60 || lines.size() > 400 || !n.isVisibleToUser()) return;
        boolean acts = n.isClickable() || n.isEditable() || n.isCheckable();
        String own = own(n);
        if (acts) {
            String words = own.isEmpty() ? below(n, 0) : own;
            seen.add(n);
            String kind = n.isEditable() ? "field" : n.isCheckable() ? (n.isChecked() ? "switch, on" : "switch, off") : "button";
            lines.add("[" + seen.size() + "] " + kind + (n.isEditable() ? field(n) : words.isEmpty() ? " without a name" : " \"" + NotesReader.cut(words, 160) + "\"") + (n.isEnabled() ? "" : " (not available)"));
            if (n.isEditable()) return;
            // What stands inside is said in its name; only things of their own are listed below it.
            for (int i = 0; i < n.getChildCount(); i++) walkInside(n.getChild(i), lines, deep + 1);
            return;
        }
        if (!own.isEmpty()) lines.add(NotesReader.cut(own, 240));
        for (int i = 0; i < n.getChildCount(); i++) walk(n.getChild(i), lines, deep + 1);
    }
    private void walkInside(AccessibilityNodeInfo n, List<String> lines, int deep) {
        if (n == null || deep > 60) return;
        if (n.isClickable() || n.isEditable() || n.isCheckable()) { walk(n, lines, deep); return; }
        for (int i = 0; i < n.getChildCount(); i++) walkInside(n.getChild(i), lines, deep + 1);
    }
    private static String field(AccessibilityNodeInfo n) {
        String hint = Build.VERSION.SDK_INT >= 26 && n.getHintText() != null ? n.getHintText().toString() : "", name = n.getContentDescription() == null ? hint : n.getContentDescription().toString();
        if (n.isPassword()) return " for a password (Pandesh never fills it)";
        String has = n.getText() == null || n.isShowingHintText() ? "" : n.getText().toString();
        return " \"" + NotesReader.cut(name, 80) + "\"" + (has.isEmpty() ? ", empty" : " = \"" + NotesReader.cut(has, 300) + "\"");
    }
    private static String own(AccessibilityNodeInfo n) {
        if (n.isPassword()) return "";
        CharSequence s = n.getText() != null && n.getText().length() > 0 ? n.getText() : n.getContentDescription();
        return s == null ? "" : s.toString().replaceAll("\\s+", " ").trim();
    }
    private static String below(AccessibilityNodeInfo n, int deep) {
        StringBuilder b = new StringBuilder();
        for (int i = 0; deep < 8 && i < n.getChildCount() && b.length() < 200; i++) {
            AccessibilityNodeInfo c = n.getChild(i);
            if (c == null || c.isClickable() && deep > 0) continue;
            String s = own(c); if (s.isEmpty()) s = below(c, deep + 1);
            if (!s.isEmpty()) b.append(b.length() == 0 ? "" : ", ").append(s);
        }
        return b.toString();
    }

    // ---- doing

    private JSONObject act(JSONArray steps) throws No, JSONException {
        List<String> done = new ArrayList<>();
        try {
            for (int i = 0; i < steps.length() && i < 8; i++) {
                if (stopped) throw new No("It was stopped on the phone.");
                done.add(step(steps.getJSONObject(i)));
                pause(SETTLE_MS);
            }
        } catch (No e) {
            if (done.isEmpty()) throw e;
            try { return look(done, e.getMessage()); } catch (No e2) { throw new No("Done: " + String.join("; ", done) + ". Then it stopped: " + e.getMessage()); }
        }
        return look(done, null);
    }

    private String step(JSONObject s) throws No, JSONException {
        String what = s.getString("do");
        switch (what) {
            case "home": performGlobalAction(GLOBAL_ACTION_HOME); return "went to the home screen";
            case "wait": pause(Math.min(5, Math.max(1, s.optInt("seconds", 1))) * 1000L); return "waited";
            case "open_app": return openApp(s.getString("app"));
            case "back": root(); performGlobalAction(GLOBAL_ACTION_BACK); return "went back";
            case "scroll": return scroll(s.optString("direction", "down"));
            case "tap": {
                AccessibilityNodeInfo n = find(s.getString("on"), false);
                String words = words(n);
                if (words.isEmpty()) throw new No("That button has no name, so what it does is not known. If it sends or buys something, it needs phone_send and the person's yes.");
                if (SENDS.matcher(words).find()) throw new No("\"" + NotesReader.cut(words, 60) + "\" may send, pay, delete or confirm something. That one tap is phone_send, which asks the person.");
                press(n);
                return "tapped \"" + NotesReader.cut(words, 60) + "\"";
            }
            case "type": {
                AccessibilityNodeInfo n = find(s.optString("on"), true);
                if (n.isPassword()) throw new No("That is a password field. Pandesh never fills those in.");
                Bundle b = new Bundle();
                b.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, s.getString("text"));
                String before = String.valueOf(n.getText());
                if (!n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, b)) throw new No(NOT_TAKEN);
                // Samsung's calculator answers "done" and stays as it was.
                boolean took = false;
                for (int k = 0; k < 5 && !took; k++) { pause(150); took = !n.refresh() || took(before, String.valueOf(n.getText()), s.getString("text")); }
                if (!took) throw new No(NOT_TAKEN);
                // A search starts with Enter; anywhere else Enter may send.
                if (Build.VERSION.SDK_INT >= 30 && SEARCHES.matcher(field(n) + " " + n.getViewIdResourceName()).find()) { pause(300); n.refresh(); n.performAction(AccessibilityAction.ACTION_IME_ENTER.getId()); }
                return "typed the text";
            }
            default: throw new No("This app does not know \"" + what + "\" yet. Update it from your PC.");
        }
    }

    private String openApp(String name) throws No {
        String want = name.trim().toLowerCase(Locale.ROOT), pkg = null, label = null;
        Set<String> mine = new Store(this).apps();
        for (int round = 0; round < 2 && pkg == null; round++) for (ResolveInfo r : launchable(this)) {
            String l = r.loadLabel(getPackageManager()).toString(), p = r.activityInfo.packageName, low = l.toLowerCase(Locale.ROOT);
            if (round == 0 ? low.equals(want) : low.contains(want) || want.contains(low)) { pkg = p; label = l; if (mine.contains(p)) break; }
        }
        if (pkg == null) throw new No("There is no app called \"" + name + "\" on this phone.");
        if (NEVER.matcher(pkg).find()) throw new No("Pandesh never works in \"" + label + "\".");
        if (!mine.contains(pkg)) throw new No("Pandesh may not use \"" + label + "\"" + (mine.isEmpty() ? ": no app is picked yet" : "") + ". The apps are picked in the Pandesh app: the menu, \"What Pandesh may do on this phone\", \"Pick the apps\". Allowed now: " + allowed() + ".");
        Intent i = getPackageManager().getLaunchIntentForPackage(pkg);
        if (i == null) throw new No("\"" + label + "\" cannot be opened.");
        startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED));
        for (int k = 0; k < 25; k++) { pause(200); AccessibilityNodeInfo r = front(); if (r != null && pkg.contentEquals(String.valueOf(r.getPackageName()))) { pause(600); return "opened " + label; } }
        throw new No("\"" + label + "\" did not come to the front.");
    }

    private String scroll(String way) throws No {
        AccessibilityNodeInfo best = largest(root(), null);
        if (best == null) throw new No("Nothing here can be scrolled.");
        AccessibilityAction to = way.equals("up") ? AccessibilityAction.ACTION_SCROLL_UP : way.equals("left") ? AccessibilityAction.ACTION_SCROLL_LEFT : way.equals("right") ? AccessibilityAction.ACTION_SCROLL_RIGHT : AccessibilityAction.ACTION_SCROLL_DOWN;
        boolean back = way.equals("up") || way.equals("left");
        if (!best.performAction(to.getId()) && !best.performAction(back ? AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD : AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)) throw new No("It does not scroll any further " + way + ".");
        return "scrolled " + way;
    }
    private static AccessibilityNodeInfo largest(AccessibilityNodeInfo n, AccessibilityNodeInfo best) {
        if (n == null || !n.isVisibleToUser()) return best;
        if (n.isScrollable() && (best == null || size(n) > size(best))) best = n;
        for (int i = 0; i < n.getChildCount(); i++) best = largest(n.getChild(i), best);
        return best;
    }
    private static int size(AccessibilityNodeInfo n) { Rect r = new Rect(); n.getBoundsInScreen(r); return r.width() * r.height(); }

    /** The one button a yes is for: the app in front and its own words go onto the card. */
    private JSONObject name(String on) throws No, JSONException {
        AccessibilityNodeInfo r = root(), n = find(on, false);
        JSONArray fields = new JSONArray();
        fields(r, fields);
        String words = words(n);
        return new JSONObject().put("app", NotesReader.label(this, String.valueOf(r.getPackageName()))).put("label", words.isEmpty() ? "a button without a name" : NotesReader.cut(words, 120)).put("fields", fields);
    }
    private static void fields(AccessibilityNodeInfo n, JSONArray out) {
        if (n == null || out.length() >= 6) return;
        if (n.isEditable() && !n.isPassword() && !n.isShowingHintText() && n.getText() != null && n.getText().length() > 0) out.put(NotesReader.cut(n.getText().toString(), 300));
        for (int i = 0; i < n.getChildCount(); i++) fields(n.getChild(i), out);
    }
    /** After the yes. The same app has to be in front, and the button has to be there by the words the person saw. */
    private JSONObject send(String on, String app) throws No, JSONException {
        AccessibilityNodeInfo r = root();
        String now = NotesReader.label(this, String.valueOf(r.getPackageName()));
        if (!app.isEmpty() && !app.equals(now)) throw new No("The yes was for \"" + app + "\", but \"" + now + "\" is open now. Nothing was tapped.");
        AccessibilityNodeInfo n = find(on, false);
        String words = words(n);
        press(n);
        pause(SETTLE_MS * 2);
        List<String> done = new ArrayList<>(); done.add("tapped \"" + NotesReader.cut(words, 60) + "\"");
        return look(done, null);
    }

    private static String words(AccessibilityNodeInfo n) { String s = own(n); return s.isEmpty() ? below(n, 0) : s; }

    /** By the number of the last look, or by the words on it. A number counts only while the thing is still there. */
    private static final String NOT_TAKEN = "The field did not take the text. If the screen has keys for it, tap them one after the other.";
    /** The text stands in the field now, or something else does than before (a field may write a number its own way). */
    static boolean took(String before, String now, String text) { return now.contains(text) || !now.equals(before); }
    /** "1" in quotes is the key called 1; a bare 1 or [1] is the first thing on the list. Null: no such name. */
    static String quoted(String on) { java.util.regex.Matcher m = java.util.regex.Pattern.compile("^\"(.+)\"$").matcher(on.trim()); return m.find() ? m.group(1) : null; }

    private AccessibilityNodeInfo find(String on, boolean field) throws No {
        AccessibilityNodeInfo r = root();
        String name = quoted(on), want = name != null ? name : on.trim().replaceAll("^\\[(\\d+)]$", "$1");
        if (name == null && want.matches("\\d{1,3}")) {
            int i = Integer.parseInt(want) - 1;
            if (i < 0 || i >= seen.size() || !seenIn.contentEquals(String.valueOf(r.getPackageName())) || !seen.get(i).refresh() || !seen.get(i).isVisibleToUser()) throw new No("[" + want + "] is no longer on the screen. Look again.");
            AccessibilityNodeInfo n = seen.get(i);
            if (field && !n.isEditable()) throw new No("[" + want + "] is not a field for text.");
            return n;
        }
        List<AccessibilityNodeInfo> hits = new ArrayList<>();
        String low = want.toLowerCase(Locale.ROOT);
        for (int round = 0; round < 2 && hits.isEmpty(); round++) collect(r, low, field, round == 0, hits);
        if (field && hits.isEmpty()) { collect(r, "", true, false, hits); if (hits.size() > 1 && !low.isEmpty()) hits.clear(); }
        if (hits.isEmpty()) throw new No("\"" + on + "\" is not on the screen" + (field ? " as a field for text" : "") + ".");
        if (hits.size() > 1) throw new No("\"" + on + "\" is there " + hits.size() + " times. Look, and use the number.");
        return hits.get(0);
    }
    private static void collect(AccessibilityNodeInfo n, String low, boolean field, boolean whole, List<AccessibilityNodeInfo> hits) {
        if (n == null || !n.isVisibleToUser()) return;
        if (field ? n.isEditable() : n.isClickable() || n.isCheckable()) {
            String s = ((field ? field(n) : "") + " " + words(n)).trim().toLowerCase(Locale.ROOT);
            if (whole ? s.equals(low) || (field && s.contains("\"" + low + "\"")) : s.contains(low)) hits.add(n);
        }
        for (int i = 0; i < n.getChildCount(); i++) collect(n.getChild(i), low, field, whole, hits);
    }
    private static void press(AccessibilityNodeInfo n) throws No {
        for (AccessibilityNodeInfo x = n; x != null; x = x.getParent()) if (x.isClickable()) { if (x.isEnabled() && x.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return; break; }
        throw new No("The button did not react.");
    }

    // ---- the bar that says so, and stops it

    private void bar(boolean show) {
        main.post(() -> {
            WindowManager w = getSystemService(WindowManager.class);
            if (!show) { if (bar != null) { Button b = bar; bar = null; main.postDelayed(() -> w.removeView(b), 600); } return; }
            if (bar != null) return;
            Button b = new Button(this);
            b.setText(R.string.hands_bar); b.setAllCaps(false); b.setTextColor(0xFFFFFFFF); b.setBackgroundResource(R.drawable.bar);
            b.setOnClickListener(v -> { stopped = true; b.setText(R.string.hands_stopping); });
            WindowManager.LayoutParams p = new WindowManager.LayoutParams(-2, -2, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT);
            p.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
            p.y = Math.round(40 * getResources().getDisplayMetrics().density);
            w.addView(b, p); bar = b;
        });
    }

    // ---- which apps

    static List<ResolveInfo> launchable(Context c) { return c.getPackageManager().queryIntentActivities(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0); }
    private Set<String> home() { ResolveInfo r = getPackageManager().resolveActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0); return r == null ? Set.of() : Set.of(r.activityInfo.packageName); }
    private String allowed() { List<String> l = new ArrayList<>(); for (String p : new Store(this).apps()) l.add(NotesReader.label(this, p)); return l.isEmpty() ? "none" : String.join(", ", l); }
    private static void pause(long ms) { try { Thread.sleep(ms); } catch (InterruptedException e) { Thread.currentThread().interrupt(); } }
}
