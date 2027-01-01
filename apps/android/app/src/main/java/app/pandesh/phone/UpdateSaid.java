package app.pandesh.phone;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Android's answer to an installation (Updates). */
public final class UpdateSaid extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent in) { Updates.said(c, in); }
}
