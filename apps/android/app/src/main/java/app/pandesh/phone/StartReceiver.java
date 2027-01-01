package app.pandesh.phone;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** After a restart of the phone or an update of the app, alerts go on by themselves when they were on. */
public final class StartReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent in) {
        String a = in.getAction();
        if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) Updates.fresh(c);
        if ((Intent.ACTION_BOOT_COMPLETED.equals(a) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) && new Store(c).alerts()) AlertService.start(c);
    }
}
