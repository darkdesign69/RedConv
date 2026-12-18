package sh.vert.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.MimeTypeMap;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.OutputStream;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Streams converted files into Downloads/VERT using MediaStore (no storage
 * permission needed on Android 10+). The web side calls open -> write* -> close,
 * sending base64 chunks, so big video conversions never sit in memory twice.
 */
@CapacitorPlugin(name = "FileSaver")
public class FileSaverPlugin extends Plugin {

    private static class Session {
        Uri uri;
        OutputStream out;
        String name;
    }

    private final Map<String, Session> sessions = new ConcurrentHashMap<>();

    private static String sanitize(String name) {
        String n = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        if (n.isEmpty()) n = "VERT_file";
        return n;
    }

    private static String mimeFor(String name) {
        int dot = name.lastIndexOf('.');
        if (dot >= 0 && dot < name.length() - 1) {
            String ext = name.substring(dot + 1).toLowerCase(Locale.ROOT);
            String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
            if (mime != null) return mime;
        }
        return "application/octet-stream";
    }

    @PluginMethod
    public void open(PluginCall call) {
        String name = sanitize(call.getString("name"));
        try {
            ContentResolver resolver = getContext().getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mimeFor(name));
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/VERT");
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                call.reject("Could not create file in Downloads");
                return;
            }
            OutputStream out = resolver.openOutputStream(uri, "w");
            if (out == null) {
                resolver.delete(uri, null, null);
                call.reject("Could not open file for writing");
                return;
            }
            Session s = new Session();
            s.uri = uri;
            s.out = out;
            s.name = name;
            String id = UUID.randomUUID().toString();
            sessions.put(id, s);
            JSObject ret = new JSObject();
            ret.put("id", id);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("open failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void write(PluginCall call) {
        Session s = sessions.get(call.getString("id", ""));
        String data = call.getString("data");
        if (s == null || data == null) {
            call.reject("Invalid save session");
            return;
        }
        try {
            s.out.write(Base64.decode(data, Base64.DEFAULT));
            call.resolve();
        } catch (Exception e) {
            call.reject("write failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void close(PluginCall call) {
        Session s = sessions.remove(call.getString("id", ""));
        if (s == null) {
            call.reject("Invalid save session");
            return;
        }
        try {
            s.out.flush();
            s.out.close();
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            getContext().getContentResolver().update(s.uri, done, null, null);
            JSObject ret = new JSObject();
            ret.put("uri", s.uri.toString());
            ret.put("name", s.name);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("close failed: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void abort(PluginCall call) {
        Session s = sessions.remove(call.getString("id", ""));
        if (s != null) {
            try {
                s.out.close();
            } catch (Exception ignored) {}
            getContext().getContentResolver().delete(s.uri, null, null);
        }
        call.resolve();
    }
}
