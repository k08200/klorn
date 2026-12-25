package ai.klorn.app;

import android.content.Intent;
import android.content.res.Configuration;
import android.os.Bundle;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import androidx.core.app.NotificationManagerCompat;
import ai.klorn.app.clipboard.KlornClipboardPlugin;
import ai.klorn.app.push.KlornMessagingService;
import ai.klorn.app.push.KlornPushPlugin;
import ai.klorn.app.share.KlornSharePlugin;
import ai.klorn.app.shell.ShellWebViewClient;
import ai.klorn.app.widget.KlornWidgetPlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /**
     * Route bundle requests the way Cloudflare routes app.klorn.ai
     * (shell/ShellWebViewClient). Set right after the bridge exists, before the
     * first page load reaches the local server; service-worker fetches get the
     * same routing, as Capacitor wires them to its local server too.
     */
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // The app's own plugins register before the bridge starts.
        registerPlugin(KlornPushPlugin.class);
        registerPlugin(KlornWidgetPlugin.class);
        registerPlugin(KlornSharePlugin.class);
        registerPlugin(KlornClipboardPlugin.class);
        super.onCreate(savedInstanceState);
        ShellWebViewClient client = new ShellWebViewClient(bridge);
        bridge.setWebViewClient(client);
        if (bridge.getConfig().isResolveServiceWorkerRequests()) {
            ServiceWorkerController.getInstance().setServiceWorkerClient(
                new ServiceWorkerClient() {
                    @Override
                    public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                        return bridge.getLocalServer().shouldInterceptRequest(client.routed(request));
                    }
                }
            );
        }
    }

    /**
     * The phone switches between light and dark while the app is open. The
     * activity is kept (configChanges has uiMode), so its theme keeps the old
     * values, and the WebView takes prefers-color-scheme from that theme: the
     * system bars turned dark around a page that stayed light until a restart.
     */
    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        getTheme().applyStyle(R.style.AppTheme_NoActionBar, true);
        super.onConfigurationChanged(newConfig);
        if (bridge != null) bridge.getWebView().dispatchConfigurationChanged(newConfig);
        android.util.TypedValue v = new android.util.TypedValue();
        boolean f = getTheme().resolveAttribute(android.R.attr.isLightTheme, v, true);
        android.util.Log.i("KLORNDARK", "found " + f + " light " + v.data + " night " + (newConfig.uiMode & Configuration.UI_MODE_NIGHT_MASK));
        bridge.getWebView().postDelayed(() -> {
            android.webkit.WebSettings w = bridge.getWebView().getSettings();
            w.setMinimumLogicalFontSize(w.getMinimumLogicalFontSize() == 8 ? 7 : 8);
            android.util.Log.i("KLORNDARK", "settings touched");
        }, 5000);
    }

    /**
     * Also runs for the launch intent (BridgeActivity.load → onNewIntent). An
     * intent from a notification Klorn posted itself (push/KlornMessagingService)
     * clears that notification — an action button does not auto-cancel the way a
     * tap does — before the plugins hand the tap and its action to the app.
     */
    @Override
    protected void onNewIntent(Intent intent) {
        if (intent != null) {
            String id = intent.getStringExtra(KlornMessagingService.EXTRA_NOTIFICATION_ID);
            if (id != null) {
                try {
                    NotificationManagerCompat.from(this).cancel(Integer.parseInt(id));
                } catch (NumberFormatException ignored) {
                    // Not one of ours.
                }
            }
        }
        super.onNewIntent(intent);
    }
}
