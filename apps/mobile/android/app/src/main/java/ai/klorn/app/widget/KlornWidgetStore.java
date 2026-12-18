package ai.klorn.app.widget;

import android.content.Context;
import android.content.SharedPreferences;
import java.text.ParseException;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** The widget snapshot the app last wrote (KlornWidgetPlugin), parsed defensively. */
public final class KlornWidgetStore {

    private static final String PREFS = "klorn_widget";
    private static final String KEY = "snapshot";

    public static final class Snapshot {
        public final boolean signedIn;
        public final int push;
        public final int approvals;
        /** [start, end] epoch millis, soonest first. */
        public final List<long[]> meetings;

        Snapshot(boolean signedIn, int push, int approvals, List<long[]> meetings) {
            this.signedIn = signedIn;
            this.push = push;
            this.approvals = approvals;
            this.meetings = meetings;
        }

        /** The first meeting that has not ended at {@code now}, or null. */
        public long[] nextMeeting(long now) {
            for (long[] m : meetings) {
                if (m[1] > now) return m;
            }
            return null;
        }
    }

    private KlornWidgetStore() {}

    static void save(Context context, String json) {
        prefs(context).edit().putString(KEY, json).apply();
    }

    public static Snapshot load(Context context) {
        String raw = prefs(context).getString(KEY, null);
        if (raw == null) return new Snapshot(false, 0, 0, new ArrayList<>());
        try {
            JSONObject o = new JSONObject(raw);
            List<long[]> meetings = new ArrayList<>();
            JSONArray list = o.optJSONArray("meetings");
            if (list != null) {
                for (int i = 0; i < list.length(); i++) {
                    JSONObject m = list.optJSONObject(i);
                    if (m == null) continue;
                    long start = parseInstant(m.optString("start"));
                    long end = parseInstant(m.optString("end"));
                    if (start > 0 && end > 0) meetings.add(new long[] {start, end});
                }
            }
            return new Snapshot(
                o.optBoolean("signedIn", false),
                Math.max(0, o.optInt("push", 0)),
                Math.max(0, o.optInt("approvals", 0)),
                meetings
            );
        } catch (JSONException e) {
            return new Snapshot(false, 0, 0, new ArrayList<>());
        }
    }

    /** ISO-8601 instants as JS writes them (Date#toISOString or an offset). */
    static long parseInstant(String value) {
        if (value == null || value.isEmpty()) return -1;
        String[] patterns = {
            "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
            "yyyy-MM-dd'T'HH:mm:ssXXX",
            "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
            "yyyy-MM-dd'T'HH:mm:ss'Z'",
        };
        for (String pattern : patterns) {
            SimpleDateFormat format = new SimpleDateFormat(pattern, Locale.US);
            format.setTimeZone(TimeZone.getTimeZone("UTC"));
            format.setLenient(false);
            try {
                Date date = format.parse(value);
                if (date != null) return date.getTime();
            } catch (ParseException ignored) {
                // try the next shape
            }
        }
        return -1;
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
