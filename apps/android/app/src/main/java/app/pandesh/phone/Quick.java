package app.pandesh.phone;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.widget.RemoteViews;
import java.util.Arrays;
import java.util.List;

/** The widget on the home screen: talk, photo, a bill for JUGAAD, type. The same are behind a long press on the app's icon. */
public final class Quick extends AppWidgetProvider {
    static final String GO = "app.pandesh.phone.GO";
    /** Any app can start the main screen, so only these words are ever taken from it. */
    static final List<String> WAYS = Arrays.asList("talk", "photo", "bill", "type", "ask");

    static String way(Intent i) {
        if (i == null || !GO.equals(i.getAction()) || i.getData() == null) return null;
        String way = i.getData().getHost();
        return WAYS.contains(way) ? way : null;
    }
    static Intent intent(Context c, String way) {
        return new Intent(GO, Uri.parse("pandesh-go://" + way), c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }

    @Override public void onUpdate(Context c, AppWidgetManager m, int[] ids) {
        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.widget);
        int[] buttons = {R.id.talk, R.id.photo, R.id.bill, R.id.type};
        for (int i = 0; i < buttons.length; i++) v.setOnClickPendingIntent(buttons[i], PendingIntent.getActivity(c, i + 1, intent(c, WAYS.get(i)), PendingIntent.FLAG_IMMUTABLE));
        v.setOnClickPendingIntent(R.id.panda, AlertService.open(c));
        m.updateAppWidget(ids, v);
    }
}
