package app.pandesh.phone;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.HashSet;
import java.util.Set;
import java.util.TreeSet;
import org.json.JSONException;
import org.json.JSONObject;

/** What the app keeps: the PC's address, whether alerts are on, and the last alert it has shown. The session itself stays in the cookie store. */
final class Store {
    private final SharedPreferences p;

    Store(Context c) { p = c.getApplicationContext().getSharedPreferences("pandesh", Context.MODE_PRIVATE); }

    String origin() { return p.getString("origin", null); }
    /** Another PC: nothing of the one before is kept. */
    void connect(String origin) { p.edit().clear().putString("origin", origin).apply(); }

    boolean alerts() { return p.getBoolean("alerts", false); }
    void alerts(boolean on) { p.edit().putBoolean("alerts", on).apply(); }

    /** The apps Pandesh may use (Hands), and when it listens for its name: off, charging or always (Wake). */
    Set<String> apps() { return new TreeSet<>(p.getStringSet("apps", Set.of())); }
    void apps(Set<String> apps) { p.edit().putStringSet("apps", new HashSet<>(apps)).apply(); }
    String wake() { return p.getString("wake", "off"); }
    void wake(String when) { p.edit().putString("wake", when).apply(); }

    /** Messages that wait for the PC (Later). */
    String later() { return p.getString("later", "[]"); }
    void later(String list) { p.edit().putString("later", list).apply(); }

    /** What the PC has for this phone and is settled, and what is still open of it (Updates). */
    String offer() { return p.getString("offer", ""); }
    void offer(String mark) { p.edit().putString("offer", mark).apply(); }
    JSONObject updates() { try { return new JSONObject(p.getString("updates", "{}")); } catch (JSONException e) { return new JSONObject(); } }
    void updates(JSONObject all) { p.edit().putString("updates", all.toString()).commit(); } // the update of this app may end it a moment later

    long seen() { return p.getLong("seen", 0); }
    void seen(long n) { p.edit().putLong("seen", n).apply(); }
}
