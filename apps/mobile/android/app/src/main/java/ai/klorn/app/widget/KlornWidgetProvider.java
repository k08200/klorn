package ai.klorn.app.widget;

import ai.klorn.app.MainActivity;
import ai.klorn.app.R;
import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.text.format.DateFormat;
import android.widget.RemoteViews;
import java.util.Date;

/**
 * The home screen widget (stage 3): ① PUSH mail ② next meeting ③ approvals
 * waiting — numbers and a start time only, never mail content (the widget
 * shows without the app lock). Each cell opens ai.klorn.app://quick/<action>,
 * routed by the web app (src/platform/quick-actions.ts). Redrawn when the app
 * writes a snapshot and when the shown meeting ends.
 */
public class KlornWidgetProvider extends AppWidgetProvider {

    private static final String ACTION_TICK = "ai.klorn.app.widget.TICK";

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        render(context, manager, ids);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        if (ACTION_TICK.equals(intent.getAction())) refreshAll(context);
    }

    @Override
    public void onDisabled(Context context) {
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarms != null) alarms.cancel(tick(context));
    }

    public static void refreshAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(new ComponentName(context, KlornWidgetProvider.class));
        if (ids.length > 0) render(context, manager, ids);
    }

    private static void render(Context context, AppWidgetManager manager, int[] ids) {
        KlornWidgetStore.Snapshot s = KlornWidgetStore.load(context);
        long now = System.currentTimeMillis();
        long[] next = s.signedIn ? s.nextMeeting(now) : null;
        for (int id : ids) {
            RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_klorn);
            if (!s.signedIn) {
                views.setTextViewText(R.id.widget_push_value, "–");
                views.setTextViewText(R.id.widget_meeting_value, "–");
                views.setTextViewText(R.id.widget_approvals_value, "–");
                views.setTextViewText(R.id.widget_hint, context.getString(R.string.widget_signed_out));
            } else {
                views.setTextViewText(R.id.widget_push_value, String.valueOf(s.push));
                views.setTextViewText(R.id.widget_approvals_value, String.valueOf(s.approvals));
                views.setTextViewText(
                    R.id.widget_meeting_value,
                    next == null
                        ? context.getString(R.string.widget_no_meeting)
                        : next[0] <= now
                            ? context.getString(R.string.widget_meeting_now)
                            : DateFormat.getTimeFormat(context).format(new Date(next[0]))
                );
                views.setTextViewText(R.id.widget_hint, "");
            }
            views.setContentDescription(
                R.id.widget_push,
                context.getString(R.string.widget_push_label) + " " + (s.signedIn ? s.push : "–")
            );
            views.setContentDescription(
                R.id.widget_approvals,
                context.getString(R.string.widget_approvals_label) + " " + (s.signedIn ? s.approvals : "–")
            );
            views.setOnClickPendingIntent(R.id.widget_push, open(context, "urgent", 1));
            views.setOnClickPendingIntent(R.id.widget_meeting, open(context, "calendar", 2));
            views.setOnClickPendingIntent(R.id.widget_approvals, open(context, "approvals", 3));
            manager.updateAppWidget(id, views);
        }
        scheduleTick(context, next, now);
    }

    private static PendingIntent open(Context context, String action, int requestCode) {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse("ai.klorn.app://quick/" + action));
        intent.setClass(context, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    /** Redraw when the shown meeting starts or ends (inexact: no exact-alarm permission). */
    private static void scheduleTick(Context context, long[] next, long now) {
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarms == null) return;
        PendingIntent tick = tick(context);
        alarms.cancel(tick);
        if (next == null) return;
        long at = next[0] > now ? next[0] : next[1];
        alarms.set(AlarmManager.RTC, at + 1000, tick);
    }

    private static PendingIntent tick(Context context) {
        Intent intent = new Intent(context, KlornWidgetProvider.class).setAction(ACTION_TICK);
        return PendingIntent.getBroadcast(
            context,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }
}
