package com.stables.grill;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.net.wifi.WifiNetworkSpecifier;
import android.os.PatternMatcher;
import android.os.Build;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Iterator;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

/** window.Capacitor.Plugins.Grill (2026-12-11)
 *  startWatch({host,id,title,unitF,probe,almost,almostC,pit,pitDevC,timer,lost}) / stopWatch(): the cook recorder + alerts service
 *  readSamples({id}) / deleteSamples({id}): the service's JSON-lines log for a cook
 *  writeFile / readFile / deleteFile({name[,text]}): saved cook graphs (app-private files/cooks/)
 *  share({name,text,mime}): Android share sheet (CSV export).
 *  joinHotspot({prefix,password}) / leaveHotspot(): grill rescue (2026-12-12). Joins the grill's backup hotspot as an
 *  app-only network (Android 10+ asks the user to pick it) and routes this app's traffic through it, so mobile data
 *  can't take over the way it does when a browser is pointed at a Wi-Fi network with no internet. */
@CapacitorPlugin(name = "Grill")
public class GrillPlugin extends Plugin {
    static final String PREFS = "grill_watch";

    static File cookDir(Context c) { File d = new File(c.getFilesDir(), "cooks"); d.mkdirs(); return d; }

    private static String safe(String name) {
        if (name == null || !name.matches("[A-Za-z0-9._-]{1,80}") || name.contains("..")) return null;
        return name;
    }

    @PluginMethod
    public void startWatch(PluginCall call) {
        Context c = getContext();
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            ActivityCompat.requestPermissions(getActivity(), new String[]{Manifest.permission.POST_NOTIFICATIONS}, 7101);
        String id = safe(call.getString("id"));
        String host = call.getString("host", "");
        if (id == null || host.isEmpty()) { call.reject("bad id/host"); return; }
        SharedPreferences.Editor e = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit();
        String prev = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("id", "");
        if (!id.equals(prev)) e.putString("fired", "");          // new cook: forget alerts already sent
        e.putString("host", host).putString("pw", call.getString("password", "")).putString("id", id).putString("title", call.getString("title", "Cook"))
         .putBoolean("unitF", call.getBoolean("unitF", true))
         .putBoolean("probe", call.getBoolean("probe", true)).putBoolean("almost", call.getBoolean("almost", true))
         .putFloat("almostC", call.getFloat("almostC", 5.5f))
         .putBoolean("pit", call.getBoolean("pit", true)).putFloat("pitDevC", call.getFloat("pitDevC", 14f))
         .putBoolean("timer", call.getBoolean("timer", true)).putBoolean("lost", call.getBoolean("lost", true))
         .putBoolean("on", true).apply();
        Intent i = new Intent(c, GrillService.class);
        ContextCompat.startForegroundService(c, i);
        call.resolve();
    }

    @PluginMethod
    public void stopWatch(PluginCall call) {
        Context c = getContext();
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("on", false).apply();
        c.stopService(new Intent(c, GrillService.class));
        call.resolve();
    }

    @PluginMethod
    public void readSamples(PluginCall call) {
        String id = safe(call.getString("id"));
        if (id == null) { call.reject("bad id"); return; }
        readInto(call, new File(cookDir(getContext()), id + ".jsonl"));
    }

    @PluginMethod
    public void deleteSamples(PluginCall call) {
        String id = safe(call.getString("id"));
        if (id != null) new File(cookDir(getContext()), id + ".jsonl").delete();
        call.resolve();
    }

    @PluginMethod
    public void writeFile(PluginCall call) {
        String n = safe(call.getString("name"));
        if (n == null) { call.reject("bad name"); return; }
        try (FileOutputStream o = new FileOutputStream(new File(cookDir(getContext()), n))) {
            o.write(call.getString("text", "").getBytes(StandardCharsets.UTF_8));
            call.resolve();
        } catch (Exception ex) { call.reject(ex.toString()); }
    }

    @PluginMethod
    public void readFile(PluginCall call) {
        String n = safe(call.getString("name"));
        if (n == null) { call.reject("bad name"); return; }
        readInto(call, new File(cookDir(getContext()), n));
    }

    @PluginMethod
    public void deleteFile(PluginCall call) {
        String n = safe(call.getString("name"));
        if (n != null) new File(cookDir(getContext()), n).delete();
        call.resolve();
    }

    @PluginMethod
    public void share(PluginCall call) {
        String n = safe(call.getString("name"));
        if (n == null) { call.reject("bad name"); return; }
        try {
            File dir = new File(getContext().getCacheDir(), "exports"); dir.mkdirs();
            File f = new File(dir, n);
            try (FileOutputStream o = new FileOutputStream(f)) { o.write(call.getString("text", "").getBytes(StandardCharsets.UTF_8)); }
            Uri u = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
            Intent send = new Intent(Intent.ACTION_SEND).setType(call.getString("mime", "text/plain"))
                    .putExtra(Intent.EXTRA_STREAM, u).putExtra(Intent.EXTRA_SUBJECT, n)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(Intent.createChooser(send, n));
            call.resolve();
        } catch (Exception ex) { call.reject(ex.toString()); }
    }

    private void readInto(PluginCall call, File f) {
        JSObject r = new JSObject();
        try { r.put("text", f.exists() ? new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8) : ""); call.resolve(r); }
        catch (Exception ex) { call.reject(ex.toString()); }
    }

    /* ---------------- grill rescue: the backup hotspot as an app-only network ---------------- */
    private ConnectivityManager.NetworkCallback hotspotCb;
    private volatile Network hotspotNet;

    @PluginMethod
    public void joinHotspot(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) { call.reject("Needs Android 10 or newer"); return; }
        String prefix = call.getString("prefix", "freefall_");
        String pw = call.getString("password", "");
        if (pw.length() < 8 || pw.length() > 63) { call.reject("The hotspot password is 8 to 63 characters"); return; }
        ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        dropHotspot(cm);
        WifiNetworkSpecifier spec = new WifiNetworkSpecifier.Builder()
                .setSsidPattern(new PatternMatcher(prefix, PatternMatcher.PATTERN_PREFIX))
                .setWpa2Passphrase(pw).build();
        NetworkRequest req = new NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .setNetworkSpecifier(spec).build();
        final boolean[] done = { false };
        ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network n) {
                hotspotNet = n;
                cm.bindProcessToNetwork(n);
                if (!done[0]) { done[0] = true; call.resolve(); }
            }
            @Override public void onUnavailable() {
                if (hotspotCb == this) hotspotCb = null;
                if (!done[0]) { done[0] = true; call.reject("No grill hotspot joined"); }
            }
            @Override public void onLost(Network n) {
                if (hotspotCb == this) { cm.bindProcessToNetwork(null); hotspotNet = null; }
            }
        };
        hotspotCb = cb;
        try { cm.requestNetwork(req, cb, 120000); }
        catch (Exception ex) { hotspotCb = null; call.reject(ex.toString()); }
    }

    /** hotspotHttp({url,method,headers,body,timeout}) -> {status,data}: one request sent on the joined hotspot's own
     *  sockets (Network.openConnection), so it reaches the grill whatever the phone does with its default route. */
    @PluginMethod
    public void hotspotHttp(PluginCall call) {
        Network n = hotspotNet;
        if (n == null) { call.reject("Not joined to the grill's hotspot"); return; }
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) n.openConnection(new URL(call.getString("url")));
            int to = call.getInt("timeout", 6000);
            c.setConnectTimeout(to); c.setReadTimeout(to + 4000);
            c.setRequestMethod(call.getString("method", "GET"));
            JSObject h = call.getObject("headers", new JSObject());
            for (Iterator<String> it = h.keys(); it.hasNext(); ) { String k = it.next(); c.setRequestProperty(k, h.getString(k)); }
            String body = call.getString("body");
            if (body != null) {
                c.setDoOutput(true);
                try (OutputStream o = c.getOutputStream()) { o.write(body.getBytes(StandardCharsets.UTF_8)); }
            }
            int st = c.getResponseCode();
            InputStream in = st >= 400 ? c.getErrorStream() : c.getInputStream();
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            if (in != null) try (InputStream i = in) { byte[] b = new byte[4096]; int r; while ((r = i.read(b)) > 0) buf.write(b, 0, r); }
            JSObject res = new JSObject();
            res.put("status", st); res.put("data", buf.toString("UTF-8"));
            call.resolve(res);
        } catch (Exception ex) { call.reject(ex.getClass().getSimpleName() + ": " + ex.getMessage()); }
        finally { if (c != null) c.disconnect(); }
    }

    @PluginMethod
    public void leaveHotspot(PluginCall call) {
        dropHotspot((ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE));
        call.resolve();
    }

    private void dropHotspot(ConnectivityManager cm) {
        if (hotspotCb == null) return;
        cm.bindProcessToNetwork(null);
        hotspotNet = null;
        try { cm.unregisterNetworkCallback(hotspotCb); } catch (Exception ignored) { }
        hotspotCb = null;
    }

    @Override
    protected void handleOnDestroy() {
        dropHotspot((ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE));
    }
}
