package app.pandesh.phone;

import android.app.Activity;
import android.net.Uri;
import android.os.Bundle;
import android.widget.TextView;
import android.widget.Toast;

/** "Install now": shows that it is being prepared, until Android's own question takes over. */
public final class UpdateNow extends Activity {
    /** The one that is open: only from a screen of the app may Android's question be shown. */
    static volatile UpdateNow open;
    private boolean asked;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Uri u = getIntent().getData();
        if (u == null || saved != null) { finish(); return; }
        if (!getPackageManager().canRequestPackageInstalls()) { startActivity(Updates.allow(this)); finish(); return; }
        int p = Math.round(24 * getResources().getDisplayMetrics().density);
        TextView t = new TextView(this);
        t.setText(R.string.up_preparing); t.setTextSize(17); t.setPadding(p, p, p, p);
        setContentView(t);
        open = this;
        new Thread(() -> {
            if (!Updates.now(getApplicationContext(), u.getSchemeSpecificPart())) runOnUiThread(() -> { if (!isFinishing()) { Toast.makeText(this, R.string.up_not_now, Toast.LENGTH_LONG).show(); finish(); } });
        }, "update").start();
    }
    /** Android's question lies over this one; when it is answered, there is nothing left to show here. */
    @Override protected void onPause() { super.onPause(); asked = true; }
    @Override protected void onResume() { super.onResume(); if (asked) finish(); }
    @Override protected void onDestroy() { super.onDestroy(); if (open == this) open = null; }
}
