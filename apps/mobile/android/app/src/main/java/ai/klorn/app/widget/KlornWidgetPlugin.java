package ai.klorn.app.widget;

import android.content.Context;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The web app's side of the home screen widget (src/platform/widget-data.ts):
 * stores the latest snapshot — counts and meeting times only, never mail
 * content — and redraws every placed widget.
 */
@CapacitorPlugin(name = "KlornWidget")
public class KlornWidgetPlugin extends Plugin {

    @PluginMethod
    public void publish(PluginCall call) {
        String snapshot = call.getString("snapshot");
        if (snapshot == null) {
            call.reject("snapshot is required");
            return;
        }
        Context context = getContext();
        KlornWidgetStore.save(context, snapshot);
        KlornWidgetProvider.refreshAll(context);
        call.resolve(new JSObject());
    }
}
