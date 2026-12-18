package ai.klorn.app.share;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * "Send with Klorn" (src/platform/share-intake.ts): keeps what an ACTION_SEND
 * or ACTION_SEND_MULTIPLE intent shared (MainActivity's share filters) until
 * the app takes it, and tells the app with a {@code share} event. Text and the
 * subject are held at once; files are copied off the main thread into
 * cacheDir/klorn-share/ (the last share's copies are cleared), at most the
 * server's caps — 10 files, 25 MB in all — and what the caps leave out is
 * named in {@code skipped}. Only content:// streams from other apps are read:
 * a file:// path, or a link to this app's own FileProvider, could hand the
 * app's private files to a mail. Registered in MainActivity.
 */
@CapacitorPlugin(name = "KlornShare")
public class KlornSharePlugin extends Plugin {

    /** Matches SHARE_MAX_BODY in share-intake.ts; the app clamps again. */
    private static final int MAX_TEXT = 20_000;
    private static final int MAX_SUBJECT = 300;
    /** The server's attachment caps (email-mutations.ts). */
    private static final int MAX_FILES = 10;
    private static final long MAX_FILE_BYTES = 25L * 1024 * 1024;
    private static final String SHARE_DIR = "klorn-share";

    private final ExecutorService copier = Executors.newSingleThreadExecutor();
    private String pending;
    /** Bumped per share, so a slow copy never overwrites a newer share. */
    private int generation;

    @Override
    public void load() {
        if (getActivity() != null) capture(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (capture(intent)) notifyListeners("share", new JSObject());
    }

    @Override
    protected void handleOnDestroy() {
        copier.shutdown();
        super.handleOnDestroy();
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

    /**
     * True when the intent was a text share this plugin now holds. A share
     * with files is held once its copies are made, then announced with a
     * retained {@code share} event (the app may not be listening yet).
     */
    private synchronized boolean capture(Intent intent) {
        if (intent == null) return false;
        String action = intent.getAction();
        boolean single = Intent.ACTION_SEND.equals(action);
        if (!single && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return false;
        // Reopened from recents: the share was already handed over.
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false;
        String type = intent.getType();
        String text = clamp(intent.getCharSequenceExtra(Intent.EXTRA_TEXT), MAX_TEXT);
        String subject = clamp(intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT), MAX_SUBJECT);
        List<Uri> streams = streams(intent, single);
        // Taken once: the same intent object comes back through load and onNewIntent.
        intent.setAction(Intent.ACTION_MAIN);
        int mine = ++generation;
        if (streams.isEmpty()) {
            if (type == null || !type.startsWith("text/")) return false;
            if (text == null && subject == null) return false;
            JSONObject share = baseShare(text, subject);
            if (share == null) return false;
            pending = share.toString();
            return true;
        }
        final Context context = getContext();
        final String fallbackType = type;
        copier.execute(() -> {
            JSONObject share = baseShare(text, subject);
            if (share == null) return;
            try {
                copyStreams(context, streams, fallbackType, share);
            } catch (JSONException e) {
                return;
            }
            synchronized (KlornSharePlugin.this) {
                if (mine != generation) return;
                pending = share.toString();
            }
            notifyListeners("share", new JSObject(), true);
        });
        return false;
    }

    private static JSONObject baseShare(String text, String subject) {
        JSONObject share = new JSONObject();
        try {
            if (text != null) share.put("text", text);
            if (subject != null) share.put("subject", subject);
            share.put("at", System.currentTimeMillis());
        } catch (JSONException e) {
            return null;
        }
        return share;
    }

    @SuppressWarnings("deprecation")
    private static List<Uri> streams(Intent intent, boolean single) {
        List<Uri> out = new ArrayList<>();
        if (single) {
            Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (uri != null) out.add(uri);
        } else {
            ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) for (Uri uri : list) if (uri != null) out.add(uri);
        }
        return out;
    }

    /** Copies each readable stream under the caps; entries are {name, type, path}. */
    private static void copyStreams(Context context, List<Uri> streams, String fallbackType, JSONObject share)
        throws JSONException {
        File dir = new File(context.getCacheDir(), SHARE_DIR);
        clear(dir);
        if (!dir.mkdirs() && !dir.isDirectory()) return;
        ContentResolver resolver = context.getContentResolver();
        String ownAuthority = context.getPackageName() + ".fileprovider";
        JSONArray files = new JSONArray();
        String skipped = null;
        long total = 0;
        for (Uri uri : streams) {
            if (!ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) continue;
            if (ownAuthority.equals(uri.getAuthority())) continue;
            if (files.length() >= MAX_FILES) {
                skipped = "count";
                break;
            }
            String name = displayName(resolver, uri);
            String type = resolver.getType(uri);
            if (type == null || type.isEmpty() || type.contains("*")) type = typeFromName(name, fallbackType);
            File target = new File(dir, files.length() + "-" + name);
            long copied = copy(resolver, uri, target, MAX_FILE_BYTES - total);
            if (copied == -2) {
                skipped = "size";
                break;
            }
            if (copied < 0) continue;
            total += copied;
            JSONObject file = new JSONObject();
            file.put("name", name);
            file.put("type", type == null ? "application/octet-stream" : type);
            file.put("path", target.getAbsolutePath());
            files.put(file);
        }
        if (files.length() > 0) share.put("files", files);
        if (skipped != null) share.put("skipped", skipped);
    }

    /** Bytes copied; -1 when it could not be read, -2 when it went over {@code budget}. */
    private static long copy(ContentResolver resolver, Uri uri, File target, long budget) {
        long copied = 0;
        try (InputStream in = resolver.openInputStream(uri); OutputStream out = new FileOutputStream(target)) {
            if (in == null) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
                return -1;
            }
            byte[] buffer = new byte[64 * 1024];
            int n;
            while ((n = in.read(buffer)) != -1) {
                copied += n;
                if (copied > budget) {
                    out.close();
                    //noinspection ResultOfMethodCallIgnored
                    target.delete();
                    return -2;
                }
                out.write(buffer, 0, n);
            }
        } catch (Exception e) {
            //noinspection ResultOfMethodCallIgnored
            target.delete();
            return -1;
        }
        return copied;
    }

    private static String displayName(ContentResolver resolver, Uri uri) {
        String name = null;
        try (Cursor c = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) name = c.getString(0);
        } catch (Exception ignored) {
            // Some providers refuse the query; fall back to the path.
        }
        if (name == null) name = uri.getLastPathSegment();
        if (name == null) name = "file";
        name = name.replace('/', '_').replace('\\', '_').trim();
        if (name.isEmpty() || name.startsWith(".")) name = "file" + name;
        return name.length() > 200 ? name.substring(name.length() - 200) : name;
    }

    private static String typeFromName(String name, String fallback) {
        int dot = name.lastIndexOf('.');
        if (dot >= 0) {
            String ext = name.substring(dot + 1).toLowerCase(java.util.Locale.ROOT);
            String fromExt = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
            if (fromExt != null) return fromExt;
        }
        return fallback != null && !fallback.contains("*") ? fallback : null;
    }

    private static void clear(File dir) {
        File[] children = dir.listFiles();
        if (children != null) for (File child : children) {
            //noinspection ResultOfMethodCallIgnored
            child.delete();
        }
    }
}
