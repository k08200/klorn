package ai.klorn.app.share;

import android.content.Intent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * "Send with Klorn" (src/platform/share-intake.ts): keeps the text and subject
 * of an ACTION_SEND text/plain intent (MainActivity's share filter) until the
 * app takes it, and tells the app with a {@code share} event. Text only — the
 * app has no attachments in compose yet. Registered in MainActivity.
 */
@CapacitorPlugin(name = "KlornShare")
public class KlornSharePlugin extends Plugin {

    /** Matches SHARE_MAX_BODY in share-intake.ts; the app clamps again. */
    private static final int MAX_TEXT = 20_000;
    private static final int MAX_SUBJECT = 300;

    private String pending;

    @Override
    public void load() {
        if (getActivity() != null) capture(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (capture(intent)) notifyListeners("share", new JSObject());
    }

    @PluginMethod
    public void take(PluginCall call) {
        JSObject result = new JSObject();
        synchronized (this) {
            if (pending != null) result.put("share", pending);
            pending = null;
        }
        call.resolve(result);
    }

    private static String clamp(CharSequence value, int max) {
        if (value == null) return null;
        String s = value.toString();
        return s.length() > max ? s.substring(0, max) : s;
    }

    /** True when the intent was a share this plugin now holds. */
    private synchronized boolean capture(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return false;
        // Reopened from recents: the share was already handed over.
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false;
        String type = intent.getType();
        if (type == null || !type.startsWith("text/")) return false;
        String text = clamp(intent.getCharSequenceExtra(Intent.EXTRA_TEXT), MAX_TEXT);
        String subject = clamp(intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT), MAX_SUBJECT);
        // Taken once: the same intent object comes back through load and onNewIntent.
        intent.setAction(Intent.ACTION_MAIN);
        if (text == null && subject == null) return false;
        JSONObject share = new JSONObject();
        try {
            if (text != null) share.put("text", text);
            if (subject != null) share.put("subject", subject);
            share.put("at", System.currentTimeMillis());
        } catch (JSONException e) {
            return false;
        }
        pending = share.toString();
        return true;
    }
}
