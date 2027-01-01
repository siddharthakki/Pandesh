package app.pandesh.phone;

import android.content.Context;
import android.content.SharedPreferences;

/** What the app keeps: the PC's address, whether alerts are on, and the last alert it has shown. The session itself stays in the cookie store. */
final class Store {
    private final SharedPreferences p;

    Store(Context c) { p = c.getApplicationContext().getSharedPreferences("pandesh", Context.MODE_PRIVATE); }

    String origin() { return p.getString("origin", null); }
    /** Another PC: nothing of the one before is kept. */
    void connect(String origin) { p.edit().clear().putString("origin", origin).apply(); }

    boolean alerts() { return p.getBoolean("alerts", false); }
    void alerts(boolean on) { p.edit().putBoolean("alerts", on).apply(); }

    /** Messages that wait for the PC (Later). */
    String later() { return p.getString("later", "[]"); }
    void later(String list) { p.edit().putString("later", list).apply(); }

    long seen() { return p.getLong("seen", 0); }
    void seen(long n) { p.edit().putLong("seen", n).apply(); }
}
