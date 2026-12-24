package ai.klorn.app.clipboard;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Copies a sign-in code (src/platform/secret-clipboard.ts). The clip is marked
 * sensitive, so Android 13+ hides it in the copy preview and keyboards leave it
 * out of their history. Android has no expiry for a clip, and only the app with
 * the focus may look at the clipboard: Klorn removes its own clip after
 * `seconds` when it still has the focus, else when the person comes back to it.
 * The text is never logged.
 */
@CapacitorPlugin(name = "KlornClipboard")
public class KlornClipboardPlugin extends Plugin {

    /** ClipDescription.EXTRA_IS_SENSITIVE (API 33); keyboards read the name on older versions too. */
    private static final String EXTRA_IS_SENSITIVE = "android.content.extra.IS_SENSITIVE";
    /** Names the clip as ours without saying what it holds. */
    private static final String LABEL = "ai.klorn.app.secret";
    /** The window gets its focus a moment after onResume. */
    private static final long FOCUS_DELAY_MS = 500;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable clear = this::clearOwnClip;
    /** When our clip is due to go, or 0 when there is none. */
    private long clearAt = 0;

    @PluginMethod
    public void copySecret(PluginCall call) {
        String text = call.getString("text");
        Integer seconds = call.getInt("seconds");
        if (text == null || text.isEmpty() || seconds == null || seconds <= 0) {
            call.reject("text and seconds are required");
            return;
        }
        handler.post(() -> {
            ClipboardManager clipboard = clipboard();
            if (clipboard == null) {
                call.reject("no clipboard");
                return;
            }
            ClipData clip = ClipData.newPlainText(LABEL, text);
            PersistableBundle extras = new PersistableBundle();
            extras.putBoolean(EXTRA_IS_SENSITIVE, true);
            clip.getDescription().setExtras(extras);
            try {
                clipboard.setPrimaryClip(clip);
            } catch (RuntimeException e) {
                call.reject("copy failed");
                return;
            }
            clearAt = System.currentTimeMillis() + seconds * 1000L;
            handler.removeCallbacks(clear);
            handler.postDelayed(clear, seconds * 1000L);
            call.resolve();
        });
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (clearAt == 0) return;
        handler.removeCallbacks(clear);
        handler.postDelayed(clear, Math.max(FOCUS_DELAY_MS, clearAt - System.currentTimeMillis()));
    }

    @Override
    protected void handleOnDestroy() {
        handler.removeCallbacks(clear);
        super.handleOnDestroy();
    }

    /** Removes the clip only while it is still ours; another app's copy is never touched. */
    private void clearOwnClip() {
        ClipboardManager clipboard = clipboard();
        if (clipboard == null || clearAt == 0) return;
        ClipDescription current = clipboard.getPrimaryClipDescription();
        // Without the focus Android answers null: onResume tries again.
        if (current == null) return;
        clearAt = 0;
        CharSequence label = current.getLabel();
        if (label == null || !LABEL.contentEquals(label)) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            clipboard.clearPrimaryClip();
        } else {
            clipboard.setPrimaryClip(ClipData.newPlainText("", ""));
        }
    }

    private ClipboardManager clipboard() {
        return (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
    }
}
