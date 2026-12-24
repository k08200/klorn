package ai.klorn.app.push;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.firebase.FirebaseApp;

/**
 * Whether this build can receive push (src/platform/push.ts). A build made
 * without google-services.json has no Firebase app, and the push plugin's
 * register() then throws on the main path and closes Klorn.
 */
@CapacitorPlugin(name = "KlornPush")
public class KlornPushPlugin extends Plugin {

    @PluginMethod
    public void available(PluginCall call) {
        JSObject result = new JSObject();
        result.put("available", !FirebaseApp.getApps(getContext()).isEmpty());
        call.resolve(result);
    }
}
