package app.pandesh.phone;

import android.app.PendingIntent;
import android.os.Build;
import android.service.quicksettings.Tile;
import android.service.quicksettings.TileService;

/** "Talk to Pandesh" among the phone's quick settings. */
public final class TalkTile extends TileService {
    @Override public void onStartListening() { Tile t = getQsTile(); if (t != null) { t.setState(Tile.STATE_INACTIVE); t.updateTile(); } }
    @SuppressWarnings("deprecation")
    @Override public void onClick() {
        Runnable go = () -> {
            if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this, 9, Quick.intent(this, "talk"), PendingIntent.FLAG_IMMUTABLE));
            else startActivityAndCollapse(Quick.intent(this, "talk"));
        };
        if (isLocked()) unlockAndRun(go); else go.run();
    }
}
