package com.stables.grill;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/** Foreground service that runs for the length of a cook (2026-12-11).
 *  Every 15 s: GET http://<host>/api/status from the FreeFall grill, append a sample to files/cooks/<id>.jsonl,
 *  keep the ongoing notification current, and raise alerts: probe almost done / done, pit out of range
 *  (only after it first reached the target), timer finished, grill unreachable for 5 min. Each alert fires once
 *  until its condition clears (state kept in prefs so a service restart doesn't repeat them). */
public class GrillService extends Service {
    static final String CH_LIVE = "grill_live", CH_ALERT = "grill_alerts_v1";
    static final int NID = 4101;
    private volatile boolean run;
    private Thread th;
    private PowerManager.WakeLock wl;

    @Override public IBinder onBind(Intent i) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        channels();
        Notification n = live("Starting…", "Connecting to the grill");
        if (Build.VERSION.SDK_INT >= 34) startForeground(NID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(NID, n);
        if (!prefs().getBoolean("on", false)) { stopSelf(); return START_NOT_STICKY; }
        if (wl == null) {
            wl = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "EmberChute:cook");
            wl.setReferenceCounted(false);
            wl.acquire(36L * 3600 * 1000);
        }
        if (th == null || !th.isAlive()) { run = true; th = new Thread(this::loop, "grill-watch"); th.start(); }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        run = false;
        if (th != null) th.interrupt();
        if (wl != null && wl.isHeld()) wl.release();
        super.onDestroy();
    }

    private SharedPreferences prefs() { return getSharedPreferences(GrillPlugin.PREFS, MODE_PRIVATE); }

    private void loop() {
        long lastOk = System.currentTimeMillis();
        boolean pitReached = false;
        Integer prevTimer = null;
        while (run) {
            SharedPreferences p = prefs();
            if (!p.getBoolean("on", false)) break;
            String host = p.getString("host", ""), id = p.getString("id", "");
            boolean F = p.getBoolean("unitF", true);
            String title = p.getString("title", "Cook");
            try {
                JSONObject s = getJson(host, p.getString("pw", ""));
                long now = System.currentTimeMillis();
                lastOk = now;
                clear("lost");
                if (prefs().getString("fired", "").contains("locked")) { clear("locked"); nm().cancel(41); }   // unlocked again: drop the stale alert
                // ---- log
                JSONObject row = new JSONObject();
                row.put("t", now);
                row.put("pit", s.opt("current_temp_c")); row.put("set", s.opt("set_temp_c")); row.put("fan", s.opt("fan_speed_pct"));
                row.put("p", s.opt("probe_temp_c")); row.put("ps", s.opt("probe_set_temp_c"));
                row.put("lid", s.optBoolean("lid_open")); row.put("on", s.optBoolean("power_on"));
                append(id, row.toString());
                // ---- alerts
                Double pit = num(s, "current_temp_c"), set = num(s, "set_temp_c");
                JSONArray pt = s.optJSONArray("probe_temp_c"), pts = s.optJSONArray("probe_set_temp_c"), pn = s.optJSONArray("probe_name");
                StringBuilder probes = new StringBuilder();
                for (int i = 0; i < 4; i++) {
                    Double t = pt != null && !pt.isNull(i) ? pt.optDouble(i) : null;
                    Double g = pts != null && !pts.isNull(i) ? pts.optDouble(i) : null;
                    String name = pn != null && !pn.isNull(i) ? pn.optString(i) : "Probe " + (i + 1);
                    if (t != null) probes.append(probes.length() > 0 ? " · " : "").append(shortName(name)).append(' ').append(fmt(t, F))
                            .append(g != null ? "/" + fmt(g, F) : "");
                    if (t == null || g == null) continue;
                    String key = "p" + i + "@" + Math.round(g);
                    if (p.getBoolean("probe", true) && t >= g) fire(key + "done", name + " is done", name + " hit " + fmt(t, F) + " (target " + fmt(g, F) + ")", 10 + i);
                    else if (p.getBoolean("almost", true) && t >= g - p.getFloat("almostC", 5.5f) && t < g)
                        fire(key + "almost", name + " is almost done", fmt(t, F) + " of " + fmt(g, F), 10 + i);
                    if (t < g - p.getFloat("almostC", 5.5f) - 3) { clear(key + "done"); clear(key + "almost"); }
                }
                boolean on = s.optBoolean("power_on");
                if (on && pit != null && set != null) {
                    float dev = p.getFloat("pitDevC", 14f);
                    if (Math.abs(pit - set) < dev * 0.5) pitReached = true;
                    if (p.getBoolean("pit", true) && pitReached) {
                        if (pit < set - dev) {
                            int fan = s.optInt("fan_speed_pct");
                            fire("pitlow", fan >= 90 ? "Fire may be going out" : "Pit is running cold",
                                    "Pit " + fmt(pit, F) + ", target " + fmt(set, F) + (fan >= 90 ? ". Fan is at " + fan + "%: check the hopper and fire." : ""), 20);
                        } else if (pit > set + dev) {
                            fire("pithigh", "Pit is running hot", "Pit " + fmt(pit, F) + ", target " + fmt(set, F) + (s.optBoolean("lid_open") ? " (lid open)" : ""), 21);
                        } else if (Math.abs(pit - set) < dev * 0.6) { clear("pitlow"); clear("pithigh"); }
                    }
                } else pitReached = false;
                Integer tr = s.isNull("timer_remaining_s") ? null : s.optInt("timer_remaining_s");
                if (p.getBoolean("timer", true) && prevTimer != null && prevTimer > 0 && tr != null && tr == 0) fire("timer" + now / 60000, "Timer finished", title, 30);
                prevTimer = tr;
                // ---- ongoing notification
                String head = (pit != null ? "Pit " + fmt(pit, F) : "Pit --") + (set != null ? " → " + fmt(set, F) : on ? "" : " (grill off)")
                        + (s.optBoolean("lid_open") ? " · lid open" : "");
                nm().notify(NID, live(title + " · " + head, probes.length() > 0 ? probes.toString() : "No probes plugged in"));
            } catch (LockedException ex) {
                // The grill answered, so it isn't lost: its password changed (or was turned on) since the cook started.
                nm().notify(NID, live(title + " · grill is locked", "The grill wants its password. Open EmberChute to enter it; logging resumes then."));
                if (p.getBoolean("lost", true)) fire("locked", "Grill password needed", "Open EmberChute and enter the grill password to keep logging " + title + ".", 41);
            } catch (Exception ex) {
                long gone = System.currentTimeMillis() - lastOk;
                nm().notify(NID, live(title + " · can't reach the grill", "Trying " + host + " (" + (gone / 60000) + " min). On Tailscale or home Wi-Fi?"));
                if (gone > 5 * 60000 && p.getBoolean("lost", true))
                    fire("lost", "Lost contact with the grill", "No answer from " + host + " for " + (gone / 60000) + " minutes. Logging resumes when it's back; the grill keeps its own 12 h history.", 40);
            }
            try { Thread.sleep(15000); } catch (InterruptedException e) { break; }
        }
        stopSelf();
    }

    // ---------------- helpers ----------------
    static class LockedException extends Exception { }

    private JSONObject getJson(String host, String pw) throws Exception {
        String base = host.startsWith("http") ? host : "http://" + host;
        HttpURLConnection c = (HttpURLConnection) new URL(base + "/api/status").openConnection();
        c.setConnectTimeout(6000); c.setReadTimeout(8000);
        if (pw != null && !pw.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + pw);
        if (c.getResponseCode() == 401) { c.disconnect(); throw new LockedException(); }
        try (InputStream in = c.getInputStream()) {
            ByteArrayOutputStream b = new ByteArrayOutputStream(); byte[] buf = new byte[2048]; int n;
            while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
            return new JSONObject(new String(b.toByteArray(), StandardCharsets.UTF_8));
        } finally { c.disconnect(); }
    }

    private void append(String id, String line) {
        if (id == null || !id.matches("[A-Za-z0-9._-]{1,80}")) return;
        try (FileOutputStream o = new FileOutputStream(new File(GrillPlugin.cookDir(this), id + ".jsonl"), true)) {
            o.write((line + "\n").getBytes(StandardCharsets.UTF_8));
        } catch (Exception ignored) { }
    }

    private static Double num(JSONObject s, String k) { return s.isNull(k) ? null : s.optDouble(k); }
    private static String fmt(double c, boolean F) { return Math.round(F ? c * 1.8 + 32 : c) + "°"; }
    private static String shortName(String n) { return n.length() > 14 ? n.substring(0, 13) + "…" : n; }

    private void fire(String key, String title, String text, int nid) {
        SharedPreferences p = prefs();
        String fired = p.getString("fired", "");
        if (("," + fired + ",").contains("," + key + ",")) return;
        p.edit().putString("fired", fired.isEmpty() ? key : fired + "," + key).apply();
        NotificationCompat.Builder b = new NotificationCompat.Builder(this, CH_ALERT)
                .setSmallIcon(R.drawable.ic_stat_grill).setContentTitle(title).setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setPriority(NotificationCompat.PRIORITY_HIGH).setCategory(NotificationCompat.CATEGORY_ALARM)
                .setAutoCancel(true).setContentIntent(openApp()).setColor(0xFFFF6A2B);
        nm().notify(nid, b.build());
    }

    private void clear(String key) {
        SharedPreferences p = prefs();
        String fired = p.getString("fired", "");
        if (!("," + fired + ",").contains("," + key + ",")) return;
        StringBuilder out = new StringBuilder();
        for (String k : fired.split(",")) if (!k.isEmpty() && !k.equals(key)) out.append(out.length() > 0 ? "," : "").append(k);
        p.edit().putString("fired", out.toString()).apply();
    }

    private Notification live(String title, String text) {
        return new NotificationCompat.Builder(this, CH_LIVE)
                .setSmallIcon(R.drawable.ic_stat_grill).setContentTitle(title).setContentText(text)
                .setOngoing(true).setOnlyAlertOnce(true).setSilent(true).setColor(0xFFFF6A2B)
                .setContentIntent(openApp()).build();
    }

    private PendingIntent openApp() {
        Intent i = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(this, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private NotificationManager nm() { return (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE); }

    private void channels() {
        NotificationManager m = nm();
        if (m.getNotificationChannel(CH_LIVE) == null) {
            NotificationChannel c = new NotificationChannel(CH_LIVE, "Cook in progress", NotificationManager.IMPORTANCE_LOW);
            c.setDescription("Live pit and probe temperatures while a cook is logging");
            m.createNotificationChannel(c);
        }
        if (m.getNotificationChannel(CH_ALERT) == null) {
            NotificationChannel c = new NotificationChannel(CH_ALERT, "Grill alerts", NotificationManager.IMPORTANCE_HIGH);
            c.setDescription("Probe done, pit too hot or cold, timer finished, lost contact");
            c.enableVibration(true);
            m.createNotificationChannel(c);
        }
    }
}
