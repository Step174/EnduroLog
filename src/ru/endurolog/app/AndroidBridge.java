package ru.endurolog.app;

import android.Manifest;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;
import org.xmlpull.v1.XmlPullParserFactory;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

public class AndroidBridge {
    private final MainActivity activity;
    private final android.webkit.WebView webView;
    private final DBHelper dbHelper;
    public static volatile boolean pendingOpenNavigator = false;

    @JavascriptInterface
    public boolean consumeOpenNavigatorFlag() {
        boolean v = pendingOpenNavigator;
        pendingOpenNavigator = false;
        return v;
    }

    public AndroidBridge(MainActivity activity, android.webkit.WebView webView, DBHelper dbHelper) {
        this.activity = activity;
        this.webView = webView;
        this.dbHelper = dbHelper;
        BetaLogger.init(activity);
    }

    /** Backward-compatible ctor (creates its own DBHelper). */
    public AndroidBridge(MainActivity activity) {
        this(activity, activity.webViewForLocation(), new DBHelper(activity));
    }

    private SQLiteDatabase db() {
        try { return dbHelper.getWritableDatabase(); }
        catch (Exception e) { logDbError("getWritableDatabase", e); throw e; }
    }

    private void logDbError(String where, Throwable t) {
        BetaLogger.log("SQLite", where + ": " + (t == null ? "" : t.toString() + "\n" + BetaLogger.stackToString(t)));
    }

    /** Called from JavaScript when an uncaught JS error happens. */
    @JavascriptInterface
    public void logJsError(String source, String message, String stack) {
        BetaLogger.log("JS", "source=" + safeJs(source) + " | message=" + safeJs(message) + " | stack=" + safeJs(stack));
    }

    /** Exports the current beta log to Download and returns the saved file name. */
    @JavascriptInterface
    public String exportLogToDownloads(String prefix) {
        try { return BetaLogger.exportLogToDownloads(prefix); }
        catch (Throwable t) { BetaLogger.log("Bridge", t); return ""; }
    }

    private String safeJs(String s) {
        if (s == null) return "";
        return s.replace("\r", " ").replace("\n", "\\n");
    }

    private String nowIso() {
        return new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US).format(new Date());
    }

    private String today() {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
    }


    @JavascriptInterface
    public String setNavigatorModeActive(final boolean active) {
        try {
            activity.setNavigatorModeActive(active);
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String setKeepScreenOn(final boolean enable) {
        try {
            activity.runOnUiThread(new Runnable() {
                @Override public void run() {
                    try {
                        if (enable) activity.getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                        else activity.getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    } catch (Exception ignored) {}
                }
            });
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }
    @JavascriptInterface
    public String setStatusBarTheme(final String theme) {
        try {
            activity.applyThemeStatusBar(theme == null ? "tactical" : theme);
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String getAppInfo() {
        try {
            JSONObject o = new JSONObject();
            o.put("name", "EnduroLog");
            o.put("version", "1.2.15-beta");
            o.put("formatVersion", "1.2");
            o.put("dbVersion", DBHelper.DB_VERSION);
            o.put("today", today());
            return o.toString();
        } catch (Exception e) { return "{\"name\":\"EnduroLog\",\"version\":\"1.2.15-beta\"}"; }
    }

    @JavascriptInterface
    public String getMotorcycles() {
        JSONArray arr = new JSONArray();
        try {
            Cursor c = db().rawQuery("SELECT id, model, year, displacement, vin, photo_path, hours, km, ble_sensor_mac, ble_last_sync, ble_battery, created_at, engine_type FROM motorcycles ORDER BY id DESC", null);
            while (c.moveToNext()) {
                JSONObject o = new JSONObject();
                o.put("id", c.getInt(0));
                o.put("model", c.getString(1));
                o.put("year", c.isNull(2) ? JSONObject.NULL : c.getInt(2));
                o.put("displacement", c.isNull(3) ? JSONObject.NULL : c.getInt(3));
                o.put("vin", c.getString(4));
                o.put("photo_path", c.getString(5));
                o.put("photo_uri", pathToUri(c.getString(5)));
                o.put("hours", c.getDouble(6));
                o.put("km", c.getDouble(7));
                o.put("ble_sensor_mac", c.getString(8));
                o.put("ble_last_sync", c.getString(9));
                o.put("ble_battery", c.isNull(10) ? JSONObject.NULL : c.getInt(10));
                o.put("created_at", c.getString(11));
                o.put("engine_type", (c.isNull(12) || c.getString(12) == null || c.getString(12).isEmpty()) ? "4T" : c.getString(12));
                arr.put(o);
            }
            c.close();
        } catch (Exception ignored) {}
        return arr.toString();
    }

    @JavascriptInterface
    public String saveMotorcycle(String json) {
        try {
            JSONObject o = new JSONObject(json);
            int id = o.optInt("id", 0);
            SQLiteDatabase db = db();
            android.content.ContentValues v = new android.content.ContentValues();
            v.put("model", o.optString("model", "Мотоцикл"));
            if (o.has("year") && !o.isNull("year")) v.put("year", o.optInt("year")); else v.putNull("year");
            if (o.has("displacement") && !o.isNull("displacement")) v.put("displacement", o.optInt("displacement")); else v.putNull("displacement");
            v.put("vin", o.optString("vin", ""));
            if (o.has("photo_path")) v.put("photo_path", o.optString("photo_path", null));
            if (o.has("hours")) v.put("hours", o.optDouble("hours", 0));
            if (o.has("km")) v.put("km", o.optDouble("km", 0));
            if (o.has("engine_type")) {
                String et = o.optString("engine_type", "4T");
                v.put("engine_type", "2T".equalsIgnoreCase(et) ? "2T" : "4T");
            }
            if (id > 0) {
                db.update("motorcycles", v, "id=?", new String[]{String.valueOf(id)});
            } else {
                id = (int) db.insert("motorcycles", null, v);
                android.content.ContentValues sv = new android.content.ContentValues();
                sv.put("motorcycle_id", id);
                sv.put("selected_season", "summer");
                sv.put("oil_ratio", "1:40");
                db.insert("setups", null, sv);
                String et = o.optString("engine_type", "4T");
                seedServiceIntervals(db, id, "2T".equalsIgnoreCase(et) ? "2T" : "4T", o.optDouble("hours", 0));
            }
            return "{\"ok\":true,\"id\":" + id + "}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    // Base service intervals seeded "out of the box" for a new motorcycle (2T / 4T).
    private void seedServiceIntervals(SQLiteDatabase db, int motorcycleId, String engineType, double startHours) {
        try {
            String[][] rows;
            if ("2T".equalsIgnoreCase(engineType)) {
                rows = new String[][]{
                    {"Трансмиссия", "Замена масла в КПП", "15.0"},
                    {"Подвеска", "Замена масла и сальников (вилка / амортизатор)", "40.0"},
                    {"Тормоза", "Прокачка и замена тормозной жидкости", "50.0"},
                    {"Двигатель", "Обслуживание воздушного фильтра", "5.0"},
                    {"Двигатель", "Ревизия поршня и мощностного клапана", "50.0"}
                };
            } else {
                rows = new String[][]{
                    {"Двигатель", "Замена масла в двигателе и фильтра", "10.0"},
                    {"Подвеска", "Замена масла и сальников (вилка / амортизатор)", "40.0"},
                    {"Тормоза", "Прокачка и замена тормозной жидкости", "50.0"},
                    {"Двигатель", "Обслуживание воздушного фильтра", "5.0"}
                };
            }
            for (String[] r : rows) {
                android.content.ContentValues iv = new android.content.ContentValues();
                iv.put("motorcycle_id", motorcycleId);
                iv.put("category", r[0]);
                iv.put("title", r[1]);
                iv.put("interval_hours", Double.parseDouble(r[2]));
                iv.put("last_service_hours", startHours);
                iv.put("is_enabled", 1);
                iv.put("notified_stage", "none");
                db.insert("service_intervals", null, iv);
            }
        } catch (Exception ignored) {}
    }

    @JavascriptInterface
    public String deleteMotorcycle(int id) {
        try {
            db().delete("motorcycles", "id=?", new String[]{String.valueOf(id)});
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String updateHoursKm(int id, double hours, double km) {
        try {
            android.content.ContentValues v = new android.content.ContentValues();
            v.put("hours", hours);
            v.put("km", km);
            db().update("motorcycles", v, "id=?", new String[]{String.valueOf(id)});
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false}"; }
    }

    @JavascriptInterface
    public String getMaintenance(int motorcycleId, String category, String query) {
        JSONArray arr = new JSONArray();
        try {
            StringBuilder sql = new StringBuilder("SELECT id, motorcycle_id, category, title, date, hours, km, cost, notes, photo_path, next_hours_interval, next_days_interval, reminder_enabled, created_at FROM maintenance_records WHERE motorcycle_id=?");
            java.util.ArrayList<String> args = new java.util.ArrayList<String>();
            args.add(String.valueOf(motorcycleId));
            if (category != null && !category.trim().isEmpty() && !"Все".equals(category)) {
                sql.append(" AND category=?");
                args.add(category);
            }
            if (query != null && !query.trim().isEmpty()) {
                sql.append(" AND (title LIKE ? OR notes LIKE ?)");
                String q = "%" + query.trim() + "%";
                args.add(q); args.add(q);
            }
            sql.append(" ORDER BY date DESC, id DESC");
            Cursor c = db().rawQuery(sql.toString(), args.toArray(new String[0]));
            while (c.moveToNext()) {
                JSONObject o = new JSONObject();
                o.put("id", c.getInt(0));
                o.put("motorcycle_id", c.getInt(1));
                o.put("category", c.getString(2));
                o.put("title", c.getString(3));
                o.put("date", c.getString(4));
                o.put("hours", c.isNull(5) ? JSONObject.NULL : c.getDouble(5));
                o.put("km", c.isNull(6) ? JSONObject.NULL : c.getDouble(6));
                o.put("cost", c.isNull(7) ? 0 : c.getDouble(7));
                o.put("notes", c.getString(8));
                o.put("photo_path", c.getString(9));
                o.put("photo_uri", pathToUri(c.getString(9)));
                o.put("next_hours_interval", c.isNull(10) ? JSONObject.NULL : c.getDouble(10));
                o.put("next_days_interval", c.isNull(11) ? JSONObject.NULL : c.getInt(11));
                o.put("reminder_enabled", c.getInt(12) == 1);
                o.put("created_at", c.getString(13));
                arr.put(o);
            }
            c.close();
        } catch (Exception ignored) {}
        return arr.toString();
    }

    @JavascriptInterface
    public String saveMaintenance(String json) {
        try {
            JSONObject o = new JSONObject(json);
            int id = o.optInt("id", 0);
            android.content.ContentValues v = new android.content.ContentValues();
            v.put("motorcycle_id", o.getInt("motorcycle_id"));
            v.put("category", o.optString("category", "Прочее"));
            v.put("title", o.optString("title", "Работа"));
            v.put("date", o.optString("date", today()));
            if (o.has("hours") && !o.isNull("hours")) v.put("hours", o.optDouble("hours")); else v.putNull("hours");
            if (o.has("km") && !o.isNull("km")) v.put("km", o.optDouble("km")); else v.putNull("km");
            v.put("cost", o.optDouble("cost", 0));
            v.put("notes", o.optString("notes", ""));
            if (o.has("photo_path")) v.put("photo_path", o.optString("photo_path", null));
            if (o.has("next_hours_interval") && !o.isNull("next_hours_interval")) v.put("next_hours_interval", o.optDouble("next_hours_interval")); else v.putNull("next_hours_interval");
            if (o.has("next_days_interval") && !o.isNull("next_days_interval")) v.put("next_days_interval", o.optInt("next_days_interval")); else v.putNull("next_days_interval");
            v.put("reminder_enabled", o.optBoolean("reminder_enabled", false) ? 1 : 0);
            if (id > 0) {
                db().update("maintenance_records", v, "id=?", new String[]{String.valueOf(id)});
            } else {
                id = (int) db().insert("maintenance_records", null, v);
            }
            // Completed work resets the matching category interval's counter to the hours at service time.
            try {
                double svcHours = o.isNull("hours") ? getMotoHours(o.getInt("motorcycle_id")) : o.optDouble("hours");
                updateIntervalOnService(db(), o.getInt("motorcycle_id"), o.optString("category", "Прочее"), o.optString("title", ""), svcHours);
            } catch (Exception ignored) {}

            boolean enabled = o.optBoolean("reminder_enabled", false);
            int days = o.optInt("next_days_interval", 0);
            String title = o.optString("title", "ТО");
            String model = getMotorcycleModel(o.getInt("motorcycle_id"));
            if (enabled && days > 0) {
                long base = System.currentTimeMillis();
                try {
                    SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
                    Date d = sdf.parse(o.optString("date", today()));
                    if (d != null) base = d.getTime();
                } catch (Exception ignored) {}
                long trigger = base + days * 24L * 60L * 60L * 1000L;
                ReminderScheduler.scheduleReminder(activity, id, "EnduroLog: пора ТО - " + model,
                        "Работа: " + title + ". Интервал: " + days + " дн.", trigger);
            } else {
                ReminderScheduler.cancelReminder(activity, id);
            }
            return "{\"ok\":true,\"id\":" + id + "}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    @JavascriptInterface
    public String deleteMaintenance(int id) {
        try {
            ReminderScheduler.cancelReminder(activity, id);
            db().delete("maintenance_records", "id=?", new String[]{String.valueOf(id)});
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false}"; }
    }

    private String getMotorcycleModel(int id) {
        Cursor c = db().rawQuery("SELECT model FROM motorcycles WHERE id=?", new String[]{String.valueOf(id)});
        String m = "мотоцикл";
        if (c.moveToFirst()) m = c.getString(0);
        c.close();
        return m;
    }

    private double getMotoHours(int id) {
        Cursor c = db().rawQuery("SELECT hours FROM motorcycles WHERE id=?", new String[]{String.valueOf(id)});
        double h = 0;
        if (c.moveToFirst()) h = c.getDouble(0);
        c.close();
        return h;
    }

    // Reset the matching service interval's last_service_hours when work is completed.
    private void updateIntervalOnService(SQLiteDatabase db, int motorcycleId, String category, String title, double hours) {
        try {
            // 1) exact (case-insensitive) title match within the motorcycle
            Cursor c = db.rawQuery("SELECT id, title FROM service_intervals WHERE motorcycle_id=? AND is_enabled=1", new String[]{String.valueOf(motorcycleId)});
            int bestId = -1;
            while (c.moveToNext()) {
                String it = c.getString(1) == null ? "" : c.getString(1);
                if (title != null && !title.isEmpty() && it.equalsIgnoreCase(title.trim())) { bestId = c.getInt(0); break; }
            }
            c.close();
            int bestIdCat = -1; double bestNextCat = Double.MAX_VALUE;
            if (bestId > 0) {
                android.content.ContentValues v = new android.content.ContentValues();
                v.put("last_service_hours", hours);
                v.put("notified_stage", "none");
                db.update("service_intervals", v, "id=?", new String[]{String.valueOf(bestId)});
                return;
            }
            // 2) fallback: nearest-due enabled interval of the same category
            Cursor c2 = db.rawQuery("SELECT id, interval_hours, last_service_hours FROM service_intervals WHERE motorcycle_id=? AND category=? AND is_enabled=1", new String[]{String.valueOf(motorcycleId), category});
            while (c2.moveToNext()) {
                int iid = c2.getInt(0);
                double iv = c2.isNull(1) ? 0 : c2.getDouble(1);
                double ls = c2.isNull(2) ? 0 : c2.getDouble(2);
                double next = ls + iv;
                if (next < bestNextCat) { bestNextCat = next; bestIdCat = iid; }
            }
            c2.close();
            if (bestIdCat > 0) {
                android.content.ContentValues v = new android.content.ContentValues();
                v.put("last_service_hours", hours);
                v.put("notified_stage", "none");
                db.update("service_intervals", v, "id=?", new String[]{String.valueOf(bestIdCat)});
            }
        } catch (Exception ignored) {}
    }

    @JavascriptInterface
    public String ensureServiceIntervals(int motorcycleId) {
        try {
            SQLiteDatabase db = db();
            int count = 0;
            Cursor c = db.rawQuery("SELECT COUNT(*) FROM service_intervals WHERE motorcycle_id=?", new String[]{String.valueOf(motorcycleId)});
            if (c.moveToFirst()) count = c.getInt(0);
            c.close();
            if (count == 0) {
                String et = "4T"; double hours = 0;
                Cursor m = db.rawQuery("SELECT engine_type, hours FROM motorcycles WHERE id=?", new String[]{String.valueOf(motorcycleId)});
                if (m.moveToFirst()) { String v = m.getString(0); et = (v == null || v.isEmpty()) ? "4T" : v; hours = m.isNull(1) ? 0 : m.getDouble(1); }
                m.close();
                seedServiceIntervals(db, motorcycleId, "2T".equalsIgnoreCase(et) ? "2T" : "4T", hours);
                return "{\"ok\":true,\"seeded\":true}";
            }
            return "{\"ok\":true,\"seeded\":false}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String getServiceIntervals(int motorcycleId) {
        JSONArray arr = new JSONArray();
        try {
            Cursor c = db().rawQuery("SELECT id, motorcycle_id, category, title, interval_hours, last_service_hours, is_enabled, notified_stage FROM service_intervals WHERE motorcycle_id=? ORDER BY id", new String[]{String.valueOf(motorcycleId)});
            while (c.moveToNext()) {
                JSONObject o = new JSONObject();
                o.put("id", c.getInt(0));
                o.put("motorcycle_id", c.isNull(1) ? JSONObject.NULL : c.getInt(1));
                o.put("category", c.getString(2));
                o.put("title", c.getString(3));
                o.put("interval_hours", c.isNull(4) ? JSONObject.NULL : c.getDouble(4));
                o.put("last_service_hours", c.isNull(5) ? 0 : c.getDouble(5));
                o.put("is_enabled", c.getInt(6) == 1);
                String ns = c.isNull(7) ? null : c.getString(7);
                o.put("notified_stage", (ns == null || ns.isEmpty()) ? "none" : ns);
                arr.put(o);
            }
            c.close();
        } catch (Exception ignored) {}
        return arr.toString();
    }

    @JavascriptInterface
    public String saveServiceInterval(String json) {
        try {
            JSONObject o = new JSONObject(json);
            int id = o.optInt("id", 0);
            android.content.ContentValues v = new android.content.ContentValues();
            v.put("motorcycle_id", o.getInt("motorcycle_id"));
            v.put("category", o.optString("category", "Прочее"));
            v.put("title", o.optString("title", "Регламент"));
            v.put("interval_hours", o.optDouble("interval_hours", 0));
            v.put("last_service_hours", o.optDouble("last_service_hours", getMotoHours(o.optInt("motorcycle_id"))));
            v.put("is_enabled", o.optBoolean("is_enabled", true) ? 1 : 0);
            SQLiteDatabase db = db();
            if (id > 0) db.update("service_intervals", v, "id=?", new String[]{String.valueOf(id)});
            else id = (int) db.insert("service_intervals", null, v);
            return "{\"ok\":true,\"id\":" + id + "}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    @JavascriptInterface
    public String deleteServiceInterval(int id) {
        try { db().delete("service_intervals", "id=?", new String[]{String.valueOf(id)}); return "{\"ok\":true}"; }
        catch (Exception e) { return "{\"ok\":false}"; }
    }

    // Persist the reminder stage transition ('none' | 'soon' | 'overdue') so notifications never spam.
    @JavascriptInterface
    public String updateIntervalNotified(int id, String stage) {
        try {
            android.content.ContentValues v = new android.content.ContentValues();
            v.put("notified_stage", (stage == null || stage.isEmpty()) ? "none" : stage);
            db().update("service_intervals", v, "id=?", new String[]{String.valueOf(id)});
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false}"; }
    }

    @JavascriptInterface
    public String showServiceNotification(String title, String text) {
        try { activity.showServiceNotification(title, text); return "{\"ok\":true}"; }
        catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String getSetup(int motorcycleId) {
        try {
            Cursor c = db().rawQuery("SELECT motorcycle_id, front_pressure, rear_pressure, fork_compression, fork_rebound, shock_compression, shock_rebound, front_sprocket, rear_sprocket, jetting, notes, selected_season, tires_note, fork_note, shock_note, transmission_note, summer_main_jet, summer_pilot_jet, summer_needle, summer_screw_map, summer_note, spring_main_jet, spring_pilot_jet, spring_needle, spring_screw_map, spring_note, winter_main_jet, winter_pilot_jet, winter_needle, winter_screw_map, winter_note, oil_ratio FROM setups WHERE motorcycle_id=?", new String[]{String.valueOf(motorcycleId)});
            JSONObject o = new JSONObject();
            o.put("motorcycle_id", motorcycleId);
            if (c.moveToFirst()) {
                o.put("front_pressure", c.isNull(1) ? JSONObject.NULL : c.getDouble(1));
                o.put("rear_pressure", c.isNull(2) ? JSONObject.NULL : c.getDouble(2));
                o.put("fork_compression", c.isNull(3) ? JSONObject.NULL : c.getInt(3));
                o.put("fork_rebound", c.isNull(4) ? JSONObject.NULL : c.getInt(4));
                o.put("shock_compression", c.isNull(5) ? JSONObject.NULL : c.getInt(5));
                o.put("shock_rebound", c.isNull(6) ? JSONObject.NULL : c.getInt(6));
                o.put("front_sprocket", c.isNull(7) ? JSONObject.NULL : c.getInt(7));
                o.put("rear_sprocket", c.isNull(8) ? JSONObject.NULL : c.getInt(8));
                o.put("jetting", c.getString(9)); // legacy
                o.put("notes", c.getString(10));   // legacy
                o.put("selected_season", c.getString(11) == null ? "summer" : c.getString(11));
                o.put("tires_note", c.getString(12));
                o.put("fork_note", c.getString(13));
                o.put("shock_note", c.getString(14));
                o.put("transmission_note", c.getString(15));
                o.put("summer_main_jet", c.getString(16));
                o.put("summer_pilot_jet", c.getString(17));
                o.put("summer_needle", c.getString(18));
                o.put("summer_screw_map", c.getString(19));
                o.put("summer_note", c.getString(20));
                o.put("spring_main_jet", c.getString(21));
                o.put("spring_pilot_jet", c.getString(22));
                o.put("spring_needle", c.getString(23));
                o.put("spring_screw_map", c.getString(24));
                o.put("spring_note", c.getString(25));
                o.put("winter_main_jet", c.getString(26));
                o.put("winter_pilot_jet", c.getString(27));
                o.put("winter_needle", c.getString(28));
                o.put("winter_screw_map", c.getString(29));
                o.put("winter_note", c.getString(30));
                o.put("oil_ratio", c.isNull(31) ? "1:40" : (c.getString(31) == null || c.getString(31).isEmpty() ? "1:40" : c.getString(31)));
            } else {
                o.put("front_pressure", JSONObject.NULL);
                o.put("rear_pressure", JSONObject.NULL);
                o.put("fork_compression", JSONObject.NULL);
                o.put("fork_rebound", JSONObject.NULL);
                o.put("shock_compression", JSONObject.NULL);
                o.put("shock_rebound", JSONObject.NULL);
                o.put("front_sprocket", JSONObject.NULL);
                o.put("rear_sprocket", JSONObject.NULL);
                o.put("jetting", "");
                o.put("notes", "");
                o.put("selected_season", "summer");
                o.put("tires_note", ""); o.put("fork_note", ""); o.put("shock_note", ""); o.put("transmission_note", "");
                o.put("summer_main_jet", ""); o.put("summer_pilot_jet", ""); o.put("summer_needle", ""); o.put("summer_screw_map", ""); o.put("summer_note", "");
                o.put("spring_main_jet", ""); o.put("spring_pilot_jet", ""); o.put("spring_needle", ""); o.put("spring_screw_map", ""); o.put("spring_note", "");
                o.put("winter_main_jet", ""); o.put("winter_pilot_jet", ""); o.put("winter_needle", "");                 o.put("winter_screw_map", ""); o.put("winter_note", "");
                o.put("oil_ratio", "1:40");
            }
            c.close();
            return o.toString();
        } catch (Exception e) { return "{}"; }
    }

    @JavascriptInterface
    public String saveSetup(String json) {
        try {
            JSONObject o = new JSONObject(json);
            int motorcycleId = o.getInt("motorcycle_id");
            android.content.ContentValues v = new android.content.ContentValues();
            v.put("motorcycle_id", motorcycleId);
            putDoubleOrNull(v, "front_pressure", o);
            putDoubleOrNull(v, "rear_pressure", o);
            putIntOrNull(v, "fork_compression", o);
            putIntOrNull(v, "fork_rebound", o);
            putIntOrNull(v, "shock_compression", o);
            putIntOrNull(v, "shock_rebound", o);
            putIntOrNull(v, "front_sprocket", o);
            putIntOrNull(v, "rear_sprocket", o);
            // legacy fields kept for compatibility
            v.put("jetting", o.optString("jetting", o.optString("summer_screw_map", "")));
            v.put("notes", o.optString("notes", o.optString("summer_note", "")));
                        v.put("selected_season", o.optString("selected_season", "summer"));
                        v.put("oil_ratio", o.optString("oil_ratio", "1:40"));
                        v.put("tires_note", o.optString("tires_note", ""));
            v.put("fork_note", o.optString("fork_note", ""));
            v.put("shock_note", o.optString("shock_note", ""));
            v.put("transmission_note", o.optString("transmission_note", ""));
            v.put("summer_main_jet", o.optString("summer_main_jet", ""));
            v.put("summer_pilot_jet", o.optString("summer_pilot_jet", ""));
            v.put("summer_needle", o.optString("summer_needle", ""));
            v.put("summer_screw_map", o.optString("summer_screw_map", ""));
            v.put("summer_note", o.optString("summer_note", ""));
            v.put("spring_main_jet", o.optString("spring_main_jet", ""));
            v.put("spring_pilot_jet", o.optString("spring_pilot_jet", ""));
            v.put("spring_needle", o.optString("spring_needle", ""));
            v.put("spring_screw_map", o.optString("spring_screw_map", ""));
            v.put("spring_note", o.optString("spring_note", ""));
            v.put("winter_main_jet", o.optString("winter_main_jet", ""));
            v.put("winter_pilot_jet", o.optString("winter_pilot_jet", ""));
            v.put("winter_needle", o.optString("winter_needle", ""));
            v.put("winter_screw_map", o.optString("winter_screw_map", ""));
            v.put("winter_note", o.optString("winter_note", ""));
            v.put("updated_at", nowIso());
            int rows = db().update("setups", v, "motorcycle_id=?", new String[]{String.valueOf(motorcycleId)});
            if (rows == 0) db().insert("setups", null, v);
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    private void putIntOrNull(android.content.ContentValues v, String key, JSONObject o) {
        if (o.has(key) && !o.isNull(key) && !o.optString(key).trim().isEmpty()) v.put(key, o.optInt(key));
        else v.putNull(key);
    }
    private void putDoubleOrNull(android.content.ContentValues v, String key, JSONObject o) {
        if (o.has(key) && !o.isNull(key) && !o.optString(key).trim().isEmpty()) v.put(key, o.optDouble(key));
        else v.putNull(key);
    }

    @JavascriptInterface
    public String getConsumables(int motorcycleId) {
        JSONArray arr = new JSONArray();
        try {
            Cursor c = db().rawQuery("SELECT id, motorcycle_id, name, part_number, quantity, notes, created_at FROM consumables WHERE motorcycle_id=? OR motorcycle_id IS NULL ORDER BY id DESC", new String[]{String.valueOf(motorcycleId)});
            while (c.moveToNext()) {
                JSONObject o = new JSONObject();
                o.put("id", c.getInt(0));
                o.put("motorcycle_id", c.isNull(1) ? JSONObject.NULL : c.getInt(1));
                o.put("name", c.getString(2));
                o.put("part_number", c.getString(3));
                o.put("quantity", c.getInt(4));
                o.put("notes", c.getString(5));
                o.put("created_at", c.getString(6));
                arr.put(o);
            }
            c.close();
        } catch (Exception ignored) {}
        return arr.toString();
    }

    @JavascriptInterface
    public String saveConsumable(String json) {
        try {
            JSONObject o = new JSONObject(json);
            int id = o.optInt("id", 0);
            android.content.ContentValues v = new android.content.ContentValues();
            if (o.has("motorcycle_id") && !o.isNull("motorcycle_id")) v.put("motorcycle_id", o.optInt("motorcycle_id")); else v.putNull("motorcycle_id");
            v.put("name", o.optString("name", ""));
            v.put("part_number", o.optString("part_number", ""));
            v.put("quantity", o.optInt("quantity", 0));
            v.put("notes", o.optString("notes", ""));
            if (id > 0) db().update("consumables", v, "id=?", new String[]{String.valueOf(id)});
            else id = (int) db().insert("consumables", null, v);
            return "{\"ok\":true,\"id\":" + id + "}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String deleteConsumable(int id) {
        try { db().delete("consumables", "id=?", new String[]{String.valueOf(id)}); return "{\"ok\":true}"; }
        catch (Exception e) { return "{\"ok\":false}"; }
    }

    @JavascriptInterface
    public String savePickedDataUrl(String dataUrl, String prefix) {
        try {
            if (dataUrl == null || !dataUrl.startsWith("data:")) return "{\"ok\":false}";
            int comma = dataUrl.indexOf(',');
            if (comma < 0) return "{\"ok\":false}";
            String meta = dataUrl.substring(5, comma);
            String b64 = dataUrl.substring(comma + 1);
            String ext = ".jpg";
            if (meta.contains("png")) ext = ".png";
            else if (meta.contains("webp")) ext = ".webp";
            byte[] bytes = android.util.Base64.decode(b64, android.util.Base64.DEFAULT);
            File dir = new File(activity.getFilesDir(), "photos");
            if (!dir.exists()) dir.mkdirs();
            File out = new File(dir, prefix + "_" + System.currentTimeMillis() + ext);
            FileOutputStream fos = new FileOutputStream(out);
            fos.write(bytes);
            fos.close();
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("path", out.getAbsolutePath());
            o.put("uri", pathToUri(out.getAbsolutePath()));
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    @JavascriptInterface
    public String exportJson() {
        try {
            JSONObject root = new JSONObject();
            root.put("format_version", "1.2");
            root.put("app_version", "1.2.15-beta");
            root.put("exported_at", nowIso());
            JSONObject data = new JSONObject();
            data.put("motorcycles", getMotorcyclesArray());
            data.put("maintenance_records", getMaintenanceArray());
            data.put("setups", getSetupsArray());
            data.put("consumables", getConsumablesArray());
            try { data.put("tracks", getTracksArray()); } catch (Exception ignored) {}
            try { data.put("track_points", getTrackPointsArray()); } catch (Exception ignored) {}
            try { data.put("service_intervals", getServiceIntervalsArray()); } catch (Exception ignored) {}
            try { data.put("waypoints", getWaypointsArray()); } catch (Exception ignored) {}
            root.put("data", data);

            File tmp = new File(activity.getCacheDir(), "endurolog_export_" + System.currentTimeMillis() + ".json");
            FileOutputStream fos = new FileOutputStream(tmp);
            fos.write(root.toString(2).getBytes(StandardCharsets.UTF_8));
            fos.close();
            String name = "EnduroLog_export_" + new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date()) + ".json";
            Uri uri = activity.saveToDownloads(tmp, "application/json", name);
            tmp.delete();
            if (uri == null) return "{\"ok\":false,\"error\":\"Не удалось сохранить файл\"}";
            shareUri(uri, "application/json", "Экспорт EnduroLog JSON");
            return "{\"ok\":true,\"name\":\"" + esc(name) + "\"}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    @JavascriptInterface
    public String exportZip() {
        try {
            File tmp = new File(activity.getCacheDir(), "endurolog_backup_" + System.currentTimeMillis() + ".zip");
            ZipOutputStream zos = new ZipOutputStream(new BufferedOutputStream(new FileOutputStream(tmp)));

            File dbFile = activity.getDatabasePath(DBHelper.DB_NAME);
            SQLiteDatabase db = db();
            try { db.rawQuery("PRAGMA wal_checkpoint(FULL)", null).close(); } catch (Exception ignored) {}
            if (dbFile.exists()) addFileToZip(zos, dbFile, "db/endurolog.db");

            File photosDir = new File(activity.getFilesDir(), "photos");
            if (photosDir.exists()) {
                File[] files = photosDir.listFiles();
                if (files != null) for (File f : files) if (f.isFile()) addFileToZip(zos, f, "photos/" + f.getName());
            }
            File[] loose = activity.getFilesDir().listFiles();
            if (loose != null) {
                for (File f : loose) {
                    if (f.isFile() && isImageName(f.getName())) addFileToZip(zos, f, "photos/" + f.getName());
                }
            }

            JSONObject meta = new JSONObject();
            meta.put("format_version", "1.2");
            meta.put("app_version", "1.2.15-beta");
            meta.put("exported_at", nowIso());
            ZipEntry me = new ZipEntry("backup_meta.json");
            zos.putNextEntry(me);
            byte[] mb = meta.toString(2).getBytes(StandardCharsets.UTF_8);
            zos.write(mb);
            zos.closeEntry();

            zos.close();
            String name = "EnduroLog_backup_" + new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date()) + ".zip";
            Uri uri = activity.saveToDownloads(tmp, "application/zip", name);
            tmp.delete();
            if (uri == null) return "{\"ok\":false,\"error\":\"Не удалось сохранить файл\"}";
            shareUri(uri, "application/zip", "Бэкап EnduroLog ZIP");
            return "{\"ok\":true,\"name\":\"" + esc(name) + "\"}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    private boolean isImageName(String n) {
        String l = n.toLowerCase(Locale.US);
        return l.endsWith(".jpg") || l.endsWith(".jpeg") || l.endsWith(".png") || l.endsWith(".webp");
    }

    private void addFileToZip(ZipOutputStream zos, File file, String entryName) throws Exception {
        ZipEntry e = new ZipEntry(entryName);
        zos.putNextEntry(e);
        FileInputStream fis = new FileInputStream(file);
        byte[] buf = new byte[8192];
        int r;
        while ((r = fis.read(buf)) != -1) zos.write(buf, 0, r);
        fis.close();
        zos.closeEntry();
    }

    @JavascriptInterface
    public String importBackupFromUri(String uriString) {
        try {
            Uri uri = Uri.parse(uriString);
            ContentResolver cr = activity.getContentResolver();
            String type = cr.getType(uri);
            String name = uriString.toLowerCase(Locale.US);
            boolean isZip = name.contains(".zip") || (type != null && type.contains("zip"));
            boolean isJson = name.contains(".json") || (type != null && type.contains("json"));

            File tmp = new File(activity.getCacheDir(), "import_tmp_" + System.currentTimeMillis() + (isZip ? ".zip" : ".bin"));
            InputStream in = cr.openInputStream(uri);
            if (in == null) return "{\"ok\":false,\"error\":\"Не удалось открыть файл\"}";
            FileOutputStream fos = new FileOutputStream(tmp);
            byte[] buf = new byte[8192]; int r;
            while ((r = in.read(buf)) != -1) fos.write(buf, 0, r);
            fos.close(); in.close();

            if (!isZip && !isJson) {
                FileInputStream fis = new FileInputStream(tmp);
                byte[] hdr = new byte[2];
                int n = fis.read(hdr); fis.close();
                if (n >= 2 && hdr[0] == 'P' && hdr[1] == 'K') isZip = true;
                else isJson = true;
            }

            String result = isZip ? importZipFile(tmp) : importJsonFile(tmp);
            tmp.delete();
            return result;
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    private String importZipFile(File zipFile) {
        try {
            File photosDir = new File(activity.getFilesDir(), "photos");
            if (!photosDir.exists()) photosDir.mkdirs();
            File tempDb = new File(activity.getCacheDir(), "restore.db");
            boolean dbFound = false;

            ZipInputStream zis = new ZipInputStream(new BufferedInputStream(new FileInputStream(zipFile)));
            ZipEntry entry;
            byte[] buf = new byte[8192];
            while ((entry = zis.getNextEntry()) != null) {
                String name = entry.getName();
                if (entry.isDirectory()) { zis.closeEntry(); continue; }
                if (name.endsWith("endurolog.db") || name.equals("db/endurolog.db")) {
                    FileOutputStream fos = new FileOutputStream(tempDb);
                    int r; while ((r = zis.read(buf)) != -1) fos.write(buf, 0, r);
                    fos.close();
                    dbFound = true;
                } else if (name.startsWith("photos/")) {
                    String fn = name.substring("photos/".length());
                    if (!fn.isEmpty()) {
                        fn = fn.replaceAll("[^a-zA-Z0-9._-]", "_");
                        File out = new File(photosDir, fn);
                        FileOutputStream fos = new FileOutputStream(out);
                        int r; while ((r = zis.read(buf)) != -1) fos.write(buf, 0, r);
                        fos.close();
                    }
                } else if (isImageName(name)) {
                    String fn = new File(name).getName().replaceAll("[^a-zA-Z0-9._-]", "_");
                    File out = new File(photosDir, fn);
                    FileOutputStream fos = new FileOutputStream(out);
                    int r; while ((r = zis.read(buf)) != -1) fos.write(buf, 0, r);
                    fos.close();
                }
                zis.closeEntry();
            }
            zis.close();

            if (!dbFound) return "{\"ok\":false,\"error\":\"В ZIP не найдена база данных endurolog.db\"}";

            SQLiteDatabase old = db();
            old.close();
            File dbFile = activity.getDatabasePath(DBHelper.DB_NAME);
            copyFile(tempDb, dbFile);
            File wal = new File(dbFile.getAbsolutePath() + "-wal");
            File shm = new File(dbFile.getAbsolutePath() + "-shm");
            if (wal.exists()) wal.delete();
            if (shm.exists()) shm.delete();
            tempDb.delete();

            // Open to trigger migration if backup is older schema
            dbHelper.getWritableDatabase();
            normalizePhotoPaths();
            ReminderScheduler.rescheduleAll(activity);
            return "{\"ok\":true,\"message\":\"Бэкап ZIP восстановлен\"}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    private void normalizePhotoPaths() {
        try {
            File photosDir = new File(activity.getFilesDir(), "photos");
            SQLiteDatabase db = db();
            Cursor c = db.rawQuery("SELECT id, photo_path FROM motorcycles WHERE photo_path IS NOT NULL AND photo_path != ''", null);
            while (c.moveToNext()) {
                int id = c.getInt(0); String p = c.getString(1);
                String np = normalizeOnePath(p, photosDir);
                if (np != null && !np.equals(p)) {
                    android.content.ContentValues v = new android.content.ContentValues();
                    v.put("photo_path", np);
                    db.update("motorcycles", v, "id=?", new String[]{String.valueOf(id)});
                }
            }
            c.close();
            Cursor c2 = db.rawQuery("SELECT id, photo_path FROM maintenance_records WHERE photo_path IS NOT NULL AND photo_path != ''", null);
            while (c2.moveToNext()) {
                int id = c2.getInt(0); String p = c2.getString(1);
                String np = normalizeOnePath(p, photosDir);
                if (np != null && !np.equals(p)) {
                    android.content.ContentValues v = new android.content.ContentValues();
                    v.put("photo_path", np);
                    db.update("maintenance_records", v, "id=?", new String[]{String.valueOf(id)});
                }
            }
            c2.close();
        } catch (Exception ignored) {}
    }

    private String normalizeOnePath(String p, File photosDir) {
        if (p == null) return null;
        File f = new File(p);
        if (f.exists()) return p;
        String base = f.getName();
        File cand = new File(photosDir, base);
        if (cand.exists()) return cand.getAbsolutePath();
        File cand2 = new File(activity.getFilesDir(), base);
        if (cand2.exists()) return cand2.getAbsolutePath();
        return p;
    }

    private String importJsonFile(File jsonFile) {
        try {
            FileInputStream fis = new FileInputStream(jsonFile);
            java.io.ByteArrayOutputStream baos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192]; int r;
            while ((r = fis.read(buf)) != -1) baos.write(buf, 0, r);
            fis.close();
            JSONObject root = new JSONObject(new String(baos.toByteArray(), StandardCharsets.UTF_8));
            JSONObject data = root.optJSONObject("data");
            if (data == null) return "{\"ok\":false,\"error\":\"Неверный формат JSON: нет поля data\"}";

            SQLiteDatabase db = db();
            db.beginTransaction();
            try {
                db.delete("maintenance_records", null, null);
                db.delete("setups", null, null);
                db.delete("consumables", null, null);
                db.delete("motorcycles", null, null);
                db.delete("track_points", null, null);
                db.delete("tracks", null, null);
                db.delete("service_intervals", null, null);
                db.delete("waypoints", null, null);

                JSONArray motos = data.optJSONArray("motorcycles");
                if (motos != null) {
                    for (int i = 0; i < motos.length(); i++) {
                        JSONObject o = motos.getJSONObject(i);
                        android.content.ContentValues v = new android.content.ContentValues();
                        if (o.has("id")) v.put("id", o.optInt("id"));
                        v.put("model", o.optString("model", "Мотоцикл"));
                        if (o.has("year") && !o.isNull("year")) v.put("year", o.optInt("year"));
                        if (o.has("displacement") && !o.isNull("displacement")) v.put("displacement", o.optInt("displacement"));
                        v.put("vin", o.optString("vin", ""));
                        v.put("photo_path", o.optString("photo_path", null));
                        v.put("hours", o.optDouble("hours", 0));
                        v.put("km", o.optDouble("km", 0));
                        String et = o.optString("engine_type", "4T");
                        v.put("engine_type", "2T".equalsIgnoreCase(et) ? "2T" : "4T");
                        if (o.has("ble_sensor_mac") && !o.isNull("ble_sensor_mac")) v.put("ble_sensor_mac", o.optString("ble_sensor_mac", null));
                        if (o.has("ble_last_sync") && !o.isNull("ble_last_sync")) v.put("ble_last_sync", o.optString("ble_last_sync", null));
                        if (o.has("ble_battery") && !o.isNull("ble_battery")) v.put("ble_battery", o.optInt("ble_battery"));
                        v.put("created_at", o.optString("created_at", nowIso()));
                        db.insert("motorcycles", null, v);
                    }
                }
                JSONArray maint = data.optJSONArray("maintenance_records");
                if (maint != null) {
                    for (int i = 0; i < maint.length(); i++) {
                        JSONObject o = maint.getJSONObject(i);
                        android.content.ContentValues v = new android.content.ContentValues();
                        if (o.has("id")) v.put("id", o.optInt("id"));
                        v.put("motorcycle_id", o.optInt("motorcycle_id"));
                        v.put("category", o.optString("category", "Прочее"));
                        v.put("title", o.optString("title", ""));
                        v.put("date", o.optString("date", today()));
                        if (o.has("hours") && !o.isNull("hours")) v.put("hours", o.optDouble("hours"));
                        if (o.has("km") && !o.isNull("km")) v.put("km", o.optDouble("km"));
                        v.put("cost", o.optDouble("cost", 0));
                        v.put("notes", o.optString("notes", ""));
                        v.put("photo_path", o.optString("photo_path", null));
                        if (o.has("next_hours_interval") && !o.isNull("next_hours_interval")) v.put("next_hours_interval", o.optDouble("next_hours_interval"));
                        if (o.has("next_days_interval") && !o.isNull("next_days_interval")) v.put("next_days_interval", o.optInt("next_days_interval"));
                        v.put("reminder_enabled", o.optBoolean("reminder_enabled", false) ? 1 : 0);
                        v.put("created_at", o.optString("created_at", nowIso()));
                        db.insert("maintenance_records", null, v);
                    }
                }
                JSONArray setups = data.optJSONArray("setups");
                if (setups != null) {
                    for (int i = 0; i < setups.length(); i++) {
                        JSONObject o = setups.getJSONObject(i);
                        android.content.ContentValues v = new android.content.ContentValues();
                        if (o.has("id")) v.put("id", o.optInt("id"));
                        v.put("motorcycle_id", o.optInt("motorcycle_id"));
                        putDoubleCV(v, "front_pressure", o);
                        putDoubleCV(v, "rear_pressure", o);
                        putIntCV(v, "fork_compression", o);
                        putIntCV(v, "fork_rebound", o);
                        putIntCV(v, "shock_compression", o);
                        putIntCV(v, "shock_rebound", o);
                        putIntCV(v, "front_sprocket", o);
                        putIntCV(v, "rear_sprocket", o);
                        v.put("jetting", o.optString("jetting", ""));
                        v.put("notes", o.optString("notes", ""));
            v.put("selected_season", o.optString("selected_season", "summer"));
            v.put("oil_ratio", o.optString("oil_ratio", "1:40"));
                        v.put("tires_note", o.optString("tires_note", ""));
                        v.put("fork_note", o.optString("fork_note", ""));
                        v.put("shock_note", o.optString("shock_note", ""));
                        v.put("transmission_note", o.optString("transmission_note", ""));
                        v.put("summer_main_jet", o.optString("summer_main_jet", ""));
                        v.put("summer_pilot_jet", o.optString("summer_pilot_jet", ""));
                        v.put("summer_needle", o.optString("summer_needle", ""));
                        v.put("summer_screw_map", o.optString("summer_screw_map", o.optString("jetting", "")));
                        v.put("summer_note", o.optString("summer_note", o.optString("notes", "")));
                        v.put("spring_main_jet", o.optString("spring_main_jet", ""));
                        v.put("spring_pilot_jet", o.optString("spring_pilot_jet", ""));
                        v.put("spring_needle", o.optString("spring_needle", ""));
                        v.put("spring_screw_map", o.optString("spring_screw_map", ""));
                        v.put("spring_note", o.optString("spring_note", ""));
                        v.put("winter_main_jet", o.optString("winter_main_jet", ""));
                        v.put("winter_pilot_jet", o.optString("winter_pilot_jet", ""));
                        v.put("winter_needle", o.optString("winter_needle", ""));
                        v.put("winter_screw_map", o.optString("winter_screw_map", ""));
                        v.put("winter_note", o.optString("winter_note", ""));
                        v.put("updated_at", o.optString("updated_at", nowIso()));
                        db.insert("setups", null, v);
                    }
                }
                JSONArray cons = data.optJSONArray("consumables");
                if (cons != null) {
                    for (int i = 0; i < cons.length(); i++) {
                        JSONObject o = cons.getJSONObject(i);
                        android.content.ContentValues v = new android.content.ContentValues();
                        if (o.has("id")) v.put("id", o.optInt("id"));
                        if (o.has("motorcycle_id") && !o.isNull("motorcycle_id")) v.put("motorcycle_id", o.optInt("motorcycle_id"));
                        v.put("name", o.optString("name", ""));
                        v.put("part_number", o.optString("part_number", ""));
                        v.put("quantity", o.optInt("quantity", 0));
                        v.put("notes", o.optString("notes", ""));
                        v.put("created_at", o.optString("created_at", nowIso()));
                        db.insert("consumables", null, v);
                    }
                }
                JSONArray tracks = data.optJSONArray("tracks");
                if (tracks != null) {
                    for (int i = 0; i < tracks.length(); i++) {
                        JSONObject o = tracks.getJSONObject(i);
                        android.content.ContentValues v = new android.content.ContentValues();
                        if (o.has("id")) v.put("id", o.optInt("id"));
                        if (o.has("motorcycle_id") && !o.isNull("motorcycle_id")) v.put("motorcycle_id", o.optInt("motorcycle_id"));
                        v.put("name", o.optString("name", ""));
                        v.put("started_at", o.optString("started_at", nowIso()));
                        v.put("finished_at", o.optString("finished_at", ""));
                        v.put("distance_km", o.optDouble("distance_km", 0));
                        v.put("duration_sec", o.optInt("duration_sec", 0));
                        v.put("max_speed_kmh", o.optDouble("max_speed_kmh", 0));
                        v.put("avg_speed_kmh", o.optDouble("avg_speed_kmh", 0));
                        v.put("elevation_gain_m", o.optDouble("elevation_gain_m", 0));
                        v.put("is_imported", o.optInt("is_imported", 0));
                        db.insert("tracks", null, v);
                    }
                }
                JSONArray points = data.optJSONArray("track_points");
                if (points != null) {
                    for (int i = 0; i < points.length(); i++) {
                        JSONObject o = points.getJSONObject(i);
                        android.content.ContentValues v = new android.content.ContentValues();
                        if (o.has("id")) v.put("id", o.optInt("id"));
                        v.put("track_id", o.optInt("track_id"));
                        v.put("lat", o.optDouble("lat", 0));
                        v.put("lon", o.optDouble("lon", 0));
                        v.put("ele", o.optDouble("ele", 0));
                        v.put("speed", o.optDouble("speed", 0));
                        v.put("timestamp", o.optString("timestamp", ""));
                        db.insert("track_points", null, v);
                    }
                }
                JSONArray intervals = data.optJSONArray("service_intervals");
                if (intervals != null) {
                    for (int i = 0; i < intervals.length(); i++) {
                        JSONObject o = intervals.getJSONObject(i);
                        android.content.ContentValues v = new android.content.ContentValues();
                        if (o.has("id")) v.put("id", o.optInt("id"));
                        if (o.has("motorcycle_id") && !o.isNull("motorcycle_id")) v.put("motorcycle_id", o.optInt("motorcycle_id"));
                        v.put("category", o.optString("category", "Прочее"));
                        v.put("title", o.optString("title", "Регламент"));
                        v.put("interval_hours", o.optDouble("interval_hours", 0));
                        v.put("last_service_hours", o.optDouble("last_service_hours", 0));
                        v.put("is_enabled", o.optBoolean("is_enabled", true) ? 1 : 0);
                        v.put("notified_stage", o.optString("notified_stage", "none"));
                        db.insert("service_intervals", null, v);
                    }
                }
                JSONArray wps = data.optJSONArray("waypoints");
                if (wps != null) {
                    for (int i = 0; i < wps.length(); i++) {
                        JSONObject o = wps.getJSONObject(i);
                        android.content.ContentValues v = new android.content.ContentValues();
                        if (o.has("id")) v.put("id", o.optInt("id"));
                        v.put("name", o.optString("name", "Метка"));
                        v.put("lat", o.optDouble("lat", 0));
                        v.put("lon", o.optDouble("lon", 0));
                        v.put("icon", o.optString("icon", "pin"));
                        v.put("is_visible", o.optInt("is_visible", 1));
                        v.put("created_at", o.optString("created_at", nowIso()));
                        db.insert("waypoints", null, v);
                    }
                }
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
            normalizePhotoPaths();
            ReminderScheduler.rescheduleAll(activity);
            return "{\"ok\":true,\"message\":\"JSON импортирован\"}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    private void putDoubleCV(android.content.ContentValues v, String key, JSONObject o) {
        if (o.has(key) && !o.isNull(key)) v.put(key, o.optDouble(key));
    }
    private void putIntCV(android.content.ContentValues v, String key, JSONObject o) {
        if (o.has(key) && !o.isNull(key)) v.put(key, o.optInt(key));
    }

    private void copyFile(File src, File dst) throws Exception {
        FileInputStream fis = new FileInputStream(src);
        FileOutputStream fos = new FileOutputStream(dst);
        byte[] buf = new byte[8192]; int r;
        while ((r = fis.read(buf)) != -1) fos.write(buf, 0, r);
        fis.close(); fos.close();
    }

    private void shareUri(Uri uri, String mime, String title) {
        try {
            android.content.Intent share = new android.content.Intent(android.content.Intent.ACTION_SEND);
            share.setType(mime);
            share.putExtra(android.content.Intent.EXTRA_STREAM, uri);
            share.addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION);
            android.content.Intent chooser = android.content.Intent.createChooser(share, title);
            chooser.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(chooser);
        } catch (Exception ignored) {}
    }

    private JSONArray getMotorcyclesArray() throws Exception {
        JSONArray arr = new JSONArray();
        Cursor c = db().rawQuery("SELECT id, model, year, displacement, vin, photo_path, hours, km, ble_sensor_mac, ble_last_sync, ble_battery, created_at, engine_type FROM motorcycles ORDER BY id", null);
        while (c.moveToNext()) {
            JSONObject o = new JSONObject();
            o.put("id", c.getInt(0));
            o.put("model", c.getString(1));
            o.put("year", c.isNull(2) ? JSONObject.NULL : c.getInt(2));
            o.put("displacement", c.isNull(3) ? JSONObject.NULL : c.getInt(3));
            o.put("vin", c.getString(4));
            o.put("photo_path", c.getString(5));
            o.put("hours", c.getDouble(6));
            o.put("km", c.getDouble(7));
            o.put("ble_sensor_mac", c.getString(8));
            o.put("ble_last_sync", c.getString(9));
            o.put("ble_battery", c.isNull(10) ? JSONObject.NULL : c.getInt(10));
            o.put("created_at", c.getString(11));
            o.put("engine_type", c.isNull(12) ? "4T" : c.getString(12));
            arr.put(o);
        }
        c.close();
        return arr;
    }
    private JSONArray getMaintenanceArray() throws Exception {
        JSONArray arr = new JSONArray();
        Cursor c = db().rawQuery("SELECT id, motorcycle_id, category, title, date, hours, km, cost, notes, photo_path, next_hours_interval, next_days_interval, reminder_enabled, created_at FROM maintenance_records ORDER BY id", null);
        while (c.moveToNext()) {
            JSONObject o = new JSONObject();
            o.put("id", c.getInt(0));
            o.put("motorcycle_id", c.getInt(1));
            o.put("category", c.getString(2));
            o.put("title", c.getString(3));
            o.put("date", c.getString(4));
            o.put("hours", c.isNull(5) ? JSONObject.NULL : c.getDouble(5));
            o.put("km", c.isNull(6) ? JSONObject.NULL : c.getDouble(6));
            o.put("cost", c.isNull(7) ? 0 : c.getDouble(7));
            o.put("notes", c.getString(8));
            o.put("photo_path", c.getString(9));
            o.put("next_hours_interval", c.isNull(10) ? JSONObject.NULL : c.getDouble(10));
            o.put("next_days_interval", c.isNull(11) ? JSONObject.NULL : c.getInt(11));
            o.put("reminder_enabled", c.getInt(12) == 1);
            o.put("created_at", c.getString(13));
            arr.put(o);
        }
        c.close();
        return arr;
    }
    private JSONArray getSetupsArray() throws Exception {
        JSONArray arr = new JSONArray();
        Cursor c = db().rawQuery("SELECT id, motorcycle_id, front_pressure, rear_pressure, fork_compression, fork_rebound, shock_compression, shock_rebound, front_sprocket, rear_sprocket, jetting, notes, selected_season, tires_note, fork_note, shock_note, transmission_note, summer_main_jet, summer_pilot_jet, summer_needle, summer_screw_map, summer_note, spring_main_jet, spring_pilot_jet, spring_needle, spring_screw_map, spring_note, winter_main_jet, winter_pilot_jet, winter_needle, winter_screw_map, winter_note, updated_at, oil_ratio FROM setups ORDER BY id", null);
        while (c.moveToNext()) {
            JSONObject o = new JSONObject();
            o.put("id", c.getInt(0));
            o.put("motorcycle_id", c.getInt(1));
            o.put("front_pressure", c.isNull(2) ? JSONObject.NULL : c.getDouble(2));
            o.put("rear_pressure", c.isNull(3) ? JSONObject.NULL : c.getDouble(3));
            o.put("fork_compression", c.isNull(4) ? JSONObject.NULL : c.getInt(4));
            o.put("fork_rebound", c.isNull(5) ? JSONObject.NULL : c.getInt(5));
            o.put("shock_compression", c.isNull(6) ? JSONObject.NULL : c.getInt(6));
            o.put("shock_rebound", c.isNull(7) ? JSONObject.NULL : c.getInt(7));
            o.put("front_sprocket", c.isNull(8) ? JSONObject.NULL : c.getInt(8));
            o.put("rear_sprocket", c.isNull(9) ? JSONObject.NULL : c.getInt(9));
            o.put("jetting", c.getString(10));
            o.put("notes", c.getString(11));
            o.put("selected_season", c.getString(12));
            o.put("tires_note", c.getString(13));
            o.put("fork_note", c.getString(14));
            o.put("shock_note", c.getString(15));
            o.put("transmission_note", c.getString(16));
            o.put("summer_main_jet", c.getString(17));
            o.put("summer_pilot_jet", c.getString(18));
            o.put("summer_needle", c.getString(19));
            o.put("summer_screw_map", c.getString(20));
            o.put("summer_note", c.getString(21));
            o.put("spring_main_jet", c.getString(22));
            o.put("spring_pilot_jet", c.getString(23));
            o.put("spring_needle", c.getString(24));
            o.put("spring_screw_map", c.getString(25));
            o.put("spring_note", c.getString(26));
            o.put("winter_main_jet", c.getString(27));
            o.put("winter_pilot_jet", c.getString(28));
            o.put("winter_needle", c.getString(29));
            o.put("winter_screw_map", c.getString(30));
            o.put("winter_note", c.getString(31));
            o.put("updated_at", c.getString(32));
            o.put("oil_ratio", c.isNull(33) ? "1:40" : (c.getString(33) == null || c.getString(33).isEmpty() ? "1:40" : c.getString(33)));
            arr.put(o);
        }
        c.close();
        return arr;
    }
    private JSONArray getServiceIntervalsArray() throws Exception {
        JSONArray arr = new JSONArray();
        Cursor c = db().rawQuery("SELECT id, motorcycle_id, category, title, interval_hours, last_service_hours, is_enabled, notified_stage FROM service_intervals ORDER BY id", null);
        while (c.moveToNext()) {
            JSONObject o = new JSONObject();
            o.put("id", c.getInt(0));
            o.put("motorcycle_id", c.isNull(1) ? JSONObject.NULL : c.getInt(1));
            o.put("category", c.getString(2));
            o.put("title", c.getString(3));
            o.put("interval_hours", c.isNull(4) ? JSONObject.NULL : c.getDouble(4));
            o.put("last_service_hours", c.isNull(5) ? 0 : c.getDouble(5));
            o.put("is_enabled", c.getInt(6) == 1);
            String ns = c.isNull(7) ? null : c.getString(7);
            o.put("notified_stage", (ns == null || ns.isEmpty()) ? "none" : ns);
            arr.put(o);
        }
        c.close();
        return arr;
    }
    private JSONArray getTracksArray() throws Exception {
        JSONArray arr = new JSONArray();
        Cursor c = db().rawQuery("SELECT id, motorcycle_id, name, started_at, finished_at, distance_km, duration_sec, max_speed_kmh, avg_speed_kmh, elevation_gain_m, is_imported FROM tracks ORDER BY id", null);
        while (c.moveToNext()) {
            JSONObject o = new JSONObject();
            o.put("id", c.getInt(0));
            o.put("motorcycle_id", c.isNull(1) ? JSONObject.NULL : c.getInt(1));
            o.put("name", c.getString(2));
            o.put("started_at", c.getString(3));
            o.put("finished_at", c.getString(4));
            o.put("distance_km", c.isNull(5) ? 0 : c.getDouble(5));
            o.put("duration_sec", c.getInt(6));
            o.put("max_speed_kmh", c.isNull(7) ? 0 : c.getDouble(7));
            o.put("avg_speed_kmh", c.isNull(8) ? 0 : c.getDouble(8));
            o.put("elevation_gain_m", c.isNull(9) ? 0 : c.getDouble(9));
            o.put("is_imported", c.getInt(10));
            arr.put(o);
        }
        c.close();
        return arr;
    }
    private JSONArray getTrackPointsArray() throws Exception {
        JSONArray arr = new JSONArray();
        Cursor c = db().rawQuery("SELECT id, track_id, lat, lon, ele, speed, timestamp FROM track_points ORDER BY id", null);
        while (c.moveToNext()) {
            JSONObject o = new JSONObject();
            o.put("id", c.getInt(0));
            o.put("track_id", c.getInt(1));
            o.put("lat", c.getDouble(2));
            o.put("lon", c.getDouble(3));
            o.put("ele", c.isNull(4) ? 0 : c.getDouble(4));
            o.put("speed", c.isNull(5) ? 0 : c.getDouble(5));
            o.put("timestamp", c.getString(6));
            arr.put(o);
        }
        c.close();
        return arr;
    }

    private JSONArray getConsumablesArray() throws Exception {
        JSONArray arr = new JSONArray();
        Cursor c = db().rawQuery("SELECT id, motorcycle_id, name, part_number, quantity, notes, created_at FROM consumables ORDER BY id", null);
        while (c.moveToNext()) {
            JSONObject o = new JSONObject();
            o.put("id", c.getInt(0));
            o.put("motorcycle_id", c.isNull(1) ? JSONObject.NULL : c.getInt(1));
            o.put("name", c.getString(2));
            o.put("part_number", c.getString(3));
            o.put("quantity", c.getInt(4));
            o.put("notes", c.getString(5));
            o.put("created_at", c.getString(6));
            arr.put(o);
        }
        c.close();
        return arr;
    }

    @JavascriptInterface
    public String importJsonText(String jsonText) {
        try {
            File tmp = new File(activity.getCacheDir(), "import_" + System.currentTimeMillis() + ".json");
            FileOutputStream fos = new FileOutputStream(tmp);
            fos.write(jsonText.getBytes(StandardCharsets.UTF_8));
            fos.close();
            String res = importJsonFile(tmp);
            tmp.delete();
            return res;
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    @JavascriptInterface
    public String startTrackRecording(int motorcycleId) {
        // Never start a foreground service before the user has granted location permission.
        if (!activity.requestStartTrack(motorcycleId)) {
            return "{\"ok\":true,\"pending\":true}";
        }
        try {
            activity.startTrackService(motorcycleId);
            return "{\"ok\":true}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    @JavascriptInterface
    public String pauseTrackRecording() {
        try {
            Intent i = new Intent(activity, TrackRecordingService.class);
            i.setAction(TrackRecordingService.ACTION_PAUSE);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) activity.startForegroundService(i);
            else activity.startService(i);
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String resumeTrackRecording() {
        try {
            Intent i = new Intent(activity, TrackRecordingService.class);
            i.setAction(TrackRecordingService.ACTION_RESUME);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) activity.startForegroundService(i);
            else activity.startService(i);
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String stopTrackRecording() {
        try {
            Intent i = new Intent(activity, TrackRecordingService.class);
            i.setAction(TrackRecordingService.ACTION_STOP);
            activity.startService(i);
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String discardTrackRecording() {
        try {
            Intent i = new Intent(activity, TrackRecordingService.class);
            i.setAction(TrackRecordingService.ACTION_DISCARD);
            activity.startService(i);
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String getTrackState() {
        String json = TrackRecordingService.getStateJson(activity);
        try {
            JSONObject o = new JSONObject(json);
            if (!o.optBoolean("recording", false)) {
                Cursor c = null;
                try {
                    c = db().rawQuery("SELECT id, started_at, distance_km, duration_sec, max_speed_kmh, avg_speed_kmh, elevation_gain_m "
                            + "FROM tracks WHERE finished_at IS NULL ORDER BY id DESC LIMIT 1", null);
                    if (c.moveToNext()) {
                        int trackId = c.getInt(0);
                        String startedAt = c.getString(1);
                        long startedMs = parseIsoMs(startedAt);
                        double distanceKm = c.isNull(2) ? 0 : c.getDouble(2);
                        double maxSpeed = c.isNull(4) ? 0 : c.getDouble(4);
                        double elevationGain = c.isNull(6) ? 0 : c.getDouble(6);
                        o.put("recording", true);
                        o.put("paused", false);
                        o.put("trackId", trackId);
                        o.put("startedMs", startedMs > 0 ? startedMs : System.currentTimeMillis());
                        o.put("startedAt", startedAt == null ? "" : startedAt);
                        o.put("distanceKm", distanceKm);
                        o.put("durationSec", c.isNull(3) ? 0 : c.getInt(3));
                        o.put("speedKmh", maxSpeed);
                        o.put("avgSpeedKmh", c.isNull(5) ? 0 : c.getDouble(5));
                        o.put("elevationGainM", elevationGain);
                        o.put("serviceError", "");
                        o.put("nowMs", System.currentTimeMillis());
                        TrackRecordingService.adoptActiveTrack(activity, trackId, startedMs, distanceKm, elevationGain, maxSpeed);
                        BetaLogger.log("Track", "getTrackState adopted unfinished trackId=" + trackId);
                    }
                } finally {
                    if (c != null) c.close();
                }
            }
            return o.toString();
        } catch (Exception e) {
            logDbError("getTrackState adopt", e);
            return json;
        }
    }

    @JavascriptInterface
    public String getTracks(int motorcycleId) {
        JSONArray arr = new JSONArray();
        try {
            String where = motorcycleId > 0 ? "WHERE motorcycle_id=? OR motorcycle_id IS NULL" : "";
            String[] args = motorcycleId > 0 ? new String[]{String.valueOf(motorcycleId)} : null;
            Cursor c = db().rawQuery("SELECT id, motorcycle_id, name, started_at, finished_at, distance_km, duration_sec, max_speed_kmh, avg_speed_kmh, elevation_gain_m, is_imported FROM tracks " + where + " ORDER BY COALESCE(finished_at, started_at) DESC, id DESC", args);
            while (c.moveToNext()) {
                JSONObject o = new JSONObject();
                o.put("id", c.getInt(0));
                o.put("motorcycle_id", c.isNull(1) ? JSONObject.NULL : c.getInt(1));
                o.put("name", c.getString(2));
                o.put("started_at", c.getString(3));
                o.put("finished_at", c.getString(4));
                o.put("distance_km", c.isNull(5) ? 0 : c.getDouble(5));
                o.put("duration_sec", c.getInt(6));
                o.put("max_speed_kmh", c.isNull(7) ? 0 : c.getDouble(7));
                o.put("avg_speed_kmh", c.isNull(8) ? 0 : c.getDouble(8));
                o.put("elevation_gain_m", c.isNull(9) ? 0 : c.getDouble(9));
                o.put("is_imported", c.getInt(10));
                arr.put(o);
            }
            c.close();
        } catch (Exception e) { logDbError("getTracks", e); }
        return arr.toString();
    }

    @JavascriptInterface
    public String getTrackPoints(int trackId) {
        JSONArray arr = new JSONArray();
        try {
            Cursor c = db().rawQuery("SELECT lat, lon, ele, speed, timestamp FROM track_points WHERE track_id=? ORDER BY id", new String[]{String.valueOf(trackId)});
            while (c.moveToNext()) {
                JSONObject o = new JSONObject();
                o.put("lat", c.getDouble(0));
                o.put("lon", c.getDouble(1));
                o.put("ele", c.isNull(2) ? 0 : c.getDouble(2));
                o.put("speed", c.isNull(3) ? 0 : c.getDouble(3));
                o.put("timestamp", c.getString(4));
                arr.put(o);
            }
            c.close();
        } catch (Exception e) { logDbError("getTrackPoints", e); }
        return arr.toString();
    }

    @JavascriptInterface
    public String renameTrack(int trackId, String name) {
        try {
            android.content.ContentValues v = new android.content.ContentValues();
            v.put("name", name == null ? "" : name.trim());
            db().update("tracks", v, "id=?", new String[]{String.valueOf(trackId)});
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String deleteTrack(int trackId) {
        try {
            SQLiteDatabase w = db();
            w.beginTransaction();
            try {
                w.delete("track_points", "track_id=?", new String[]{String.valueOf(trackId)});
                w.delete("tracks", "id=?", new String[]{String.valueOf(trackId)});
                w.setTransactionSuccessful();
            } finally {
                w.endTransaction();
            }
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
        }

    // ---------- Путевые метки (waypoints) ----------
    @JavascriptInterface
    public String getWaypoints() {
        JSONArray arr = new JSONArray();
        try {
            Cursor c = db().rawQuery("SELECT id, name, lat, lon, icon, is_visible, created_at FROM waypoints ORDER BY id DESC", null);
            while (c.moveToNext()) {
                JSONObject o = new JSONObject();
                o.put("id", c.getInt(0));
                o.put("name", c.isNull(1) ? "" : c.getString(1));
                o.put("lat", c.getDouble(2));
                o.put("lon", c.getDouble(3));
                o.put("icon", c.isNull(4) ? "pin" : c.getString(4));
                o.put("is_visible", c.isNull(5) ? 1 : c.getInt(5));
                o.put("created_at", c.isNull(6) ? "" : c.getString(6));
                arr.put(o);
            }
            c.close();
        } catch (Exception e) { logDbError("getWaypoints", e); }
        return arr.toString();
    }

    private JSONArray getWaypointsArray() {
        JSONArray arr = new JSONArray();
        try {
            Cursor c = db().rawQuery("SELECT id, name, lat, lon, icon, is_visible, created_at FROM waypoints ORDER BY id", null);
            while (c.moveToNext()) {
                JSONObject o = new JSONObject();
                o.put("id", c.getInt(0));
                o.put("name", c.isNull(1) ? "" : c.getString(1));
                o.put("lat", c.getDouble(2));
                o.put("lon", c.getDouble(3));
                o.put("icon", c.isNull(4) ? "pin" : c.getString(4));
                o.put("is_visible", c.isNull(5) ? 1 : c.getInt(5));
                o.put("created_at", c.isNull(6) ? nowIso() : c.getString(6));
                arr.put(o);
            }
            c.close();
        } catch (Exception e) { logDbError("getWaypointsArray", e); }
        return arr;
    }

    @JavascriptInterface
    public String addWaypoint(String json) {
        try {
            JSONObject o = new JSONObject(json);
            android.content.ContentValues v = new android.content.ContentValues();
            v.put("name", o.optString("name", "Метка"));
            v.put("lat", o.optDouble("lat", 0));
            v.put("lon", o.optDouble("lon", 0));
            v.put("icon", o.optString("icon", "pin"));
            v.put("is_visible", o.has("is_visible") ? (o.optInt("is_visible", 1)) : 1);
            v.put("created_at", nowIso());
            long id = db().insert("waypoints", null, v);
            return "{\"ok\":true,\"id\":" + id + "}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String updateWaypoint(String json) {
        try {
            JSONObject o = new JSONObject(json);
            int id = o.optInt("id");
            android.content.ContentValues v = new android.content.ContentValues();
            if (o.has("name")) v.put("name", o.optString("name", ""));
            if (o.has("lat")) v.put("lat", o.optDouble("lat"));
            if (o.has("lon")) v.put("lon", o.optDouble("lon"));
            if (o.has("icon")) v.put("icon", o.optString("icon", "pin"));
            if (o.has("is_visible")) v.put("is_visible", o.optInt("is_visible", 1));
            db().update("waypoints", v, "id=?", new String[]{String.valueOf(id)});
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String setWaypointVisible(int id, int visible) {
        try {
            android.content.ContentValues v = new android.content.ContentValues();
            v.put("is_visible", visible != 0 ? 1 : 0);
            db().update("waypoints", v, "id=?", new String[]{String.valueOf(id)});
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String deleteWaypoint(int id) {
        try {
            db().delete("waypoints", "id=?", new String[]{String.valueOf(id)});
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String addRideToMoto(int motorcycleId, double hours, double km) {
        try {
            SQLiteDatabase db = db();
            Cursor c = db.rawQuery("SELECT hours, km FROM motorcycles WHERE id=?", new String[]{String.valueOf(motorcycleId)});
            double h = 0, k = 0;
            if (c.moveToFirst()) { h = c.getDouble(0); k = c.getDouble(1); }
            c.close();
            android.content.ContentValues v = new android.content.ContentValues();
            v.put("hours", h + Math.max(0, hours));
            v.put("km", k + Math.max(0, km));
            db.update("motorcycles", v, "id=?", new String[]{String.valueOf(motorcycleId)});
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String importGpxBase64(String base64, int motorcycleId) {
        try {
            byte[] bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
            File tmp = new File(activity.getCacheDir(), "import_track_" + System.currentTimeMillis() + ".gpx");
            FileOutputStream fos = new FileOutputStream(tmp);
            fos.write(bytes);
            fos.close();
            String result = importGpxFile(tmp, motorcycleId);
            tmp.delete();
            return result;
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String importGpxUri(String uriString, int motorcycleId) {
        try {
            Uri uri = Uri.parse(uriString);
            InputStream in = activity.getContentResolver().openInputStream(uri);
            if (in == null) return "{\"ok\":false,\"error\":\"Не удалось открыть GPX\"}";
            File tmp = new File(activity.getCacheDir(), "import_track_" + System.currentTimeMillis() + ".gpx");
            FileOutputStream fos = new FileOutputStream(tmp);
            byte[] buf = new byte[8192]; int r;
            while ((r = in.read(buf)) != -1) fos.write(buf, 0, r);
            fos.close(); in.close();
            String result = importGpxFile(tmp, motorcycleId);
            tmp.delete();
            return result;
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    private String importGpxFile(File file, int motorcycleId) {
        try {
            XmlPullParserFactory factory = XmlPullParserFactory.newInstance();
            factory.setNamespaceAware(false);
            XmlPullParser xpp = factory.newPullParser();
            xpp.setInput(new FileInputStream(file), "UTF-8");

            String trackName = "";
            StringBuilder timeText = new StringBuilder();
            boolean inTrkpt = false;
            boolean inEle = false;
            boolean inTime = false;
            boolean inName = false;
            Double lat = null, lon = null, ele = null;
            String time = "";

            java.util.List<double[]> pts = new java.util.ArrayList<double[]>(); // lat, lon, ele
            SQLiteDatabase db = db();
            db.beginTransaction();
            long trackId = -1;
            double distanceM = 0, gainM = 0, maxSpeed = 0;
            Double firstLat = null, firstLon = null, prevLat = null, prevLon = null, prevEle = null;
            long firstMs = 0, lastMs = 0;

            int event = xpp.getEventType();
            while (event != XmlPullParser.END_DOCUMENT) {
                String tag = xpp.getName();
                if (event == XmlPullParser.START_TAG) {
                    if ("trkpt".equals(tag)) {
                        inTrkpt = true;
                        lat = parseDouble(xpp.getAttributeValue(null, "lat"));
                        lon = parseDouble(xpp.getAttributeValue(null, "lon"));
                        ele = null; time = ""; timeText.setLength(0);
                    } else if (inTrkpt && "ele".equals(tag)) inEle = true;
                    else if (inTrkpt && "time".equals(tag)) { inTime = true; timeText.setLength(0); }
                    else if (!inTrkpt && "name".equals(tag)) inName = true;
                } else if (event == XmlPullParser.TEXT) {
                    String t = xpp.getText();
                    if (inEle && t != null) ele = parseDouble(t.trim());
                    if (inTime && t != null) timeText.append(t.trim());
                    if (inName && t != null && trackName.isEmpty()) trackName = t.trim();
                } else if (event == XmlPullParser.END_TAG) {
                    if ("ele".equals(tag)) inEle = false;
                    else if ("time".equals(tag)) {
                        if (inTime) time = timeText.toString();
                        inTime = false;
                    } else if ("name".equals(tag)) inName = false;
                    else if ("trkpt".equals(tag) && inTrkpt) {
                        inTrkpt = false;
                        if (lat != null && lon != null) {
                            if (trackId < 0) {
                                android.content.ContentValues v = new android.content.ContentValues();
                                v.put("motorcycle_id", motorcycleId > 0 ? motorcycleId : null);
                                v.put("name", trackName.isEmpty() ? "GPX " + nowIso() : trackName);
                                v.put("started_at", time.isEmpty() ? nowIso() : time);
                                v.put("finished_at", (String) null);
                                v.put("is_imported", 1);
                                trackId = db.insert("tracks", null, v);
                                firstLat = lat; firstLon = lon;
                                firstMs = parseIsoMs(time); lastMs = firstMs;
                            }
                            if (prevLat != null && prevLon != null) {
                                float[] res = new float[1];
                                try { android.location.Location.distanceBetween(prevLat, prevLon, lat, lon, res); } catch (Exception ignored) {}
                                distanceM += res[0];
                                if (ele != null && prevEle != null && ele > prevEle) gainM += (ele - prevEle);
                            }
                            long ms = parseIsoMs(time);
                            if (ms > 0) {
                                if (lastMs > 0 && ms > lastMs) {
                                    double dt = (ms - lastMs) / 1000.0;
                                    float[] res = new float[1];
                                    if (dt > 0 && prevLat != null && prevLon != null) {
                                        try { android.location.Location.distanceBetween(prevLat, prevLon, lat, lon, res); } catch (Exception ignored) {}
                                        maxSpeed = Math.max(maxSpeed, (res[0] / dt) * 3.6);
                                    }
                                }
                                lastMs = Math.max(lastMs, ms);
                            }
                            android.content.ContentValues pv = new android.content.ContentValues();
                            pv.put("track_id", trackId);
                            pv.put("lat", lat); pv.put("lon", lon);
                            pv.put("ele", ele == null ? 0 : ele);
                            pv.put("speed", 0);
                            pv.put("timestamp", time.isEmpty() ? nowIso() : time);
                            db.insert("track_points", null, pv);

                            pts.add(new double[]{lat, lon, ele == null ? 0 : ele});
                            prevLat = lat; prevLon = lon; prevEle = ele;
                        }
                    }
                }
                event = xpp.next();
            }
            if (trackId >= 0) {
                long durationSec = firstMs > 0 && lastMs >= firstMs ? (lastMs - firstMs) / 1000L : 0;
                double avg = durationSec > 0 ? (distanceM / 1000.0) / (durationSec / 3600.0) : 0;
                android.content.ContentValues u = new android.content.ContentValues();
                u.put("distance_km", Math.round((distanceM / 1000.0) * 100.0) / 100.0);
                u.put("duration_sec", durationSec);
                u.put("max_speed_kmh", Math.round(maxSpeed * 10.0) / 10.0);
                u.put("avg_speed_kmh", Math.round(avg * 10.0) / 10.0);
                u.put("elevation_gain_m", Math.round(gainM));
                u.put("finished_at", lastMs > 0 ? new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US).format(new Date(lastMs)) : nowIso());
                db.update("tracks", u, "id=?", new String[]{String.valueOf(trackId)});
            }
            db.setTransactionSuccessful();
            db.endTransaction();

            JSONObject ok = new JSONObject();
            ok.put("ok", true);
            ok.put("id", trackId);
            ok.put("points", pts.size());
            return ok.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    private Double parseDouble(String s) {
        try {
            if (s == null || s.trim().isEmpty()) return null;
            return Double.valueOf(s.trim());
        } catch (Exception e) { return null; }
    }

    private long parseIsoMs(String s) {
        try {
            if (s == null || s.trim().isEmpty()) return 0;
            java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US);
            f.setLenient(true);
            java.util.Date d = f.parse(s.trim());
            return d == null ? 0 : d.getTime();
        } catch (Exception e) { return 0; }
    }

    @JavascriptInterface
    public String exportGpx(int trackId) {
        try {
            StringBuilder sb = new StringBuilder();
            sb.append("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
            sb.append("<gpx version=\"1.1\" creator=\"EnduroLog\" xmlns=\"http://www.topografix.com/GPX/1/1\">\n");
            sb.append("  <metadata><name>EnduroLog track ").append(trackId).append("</name></metadata>\n");
            sb.append("  <trk><name>EnduroLog track ").append(trackId).append("</name><trkseg>\n");
            Cursor c = db().rawQuery("SELECT lat, lon, ele, timestamp FROM track_points WHERE track_id=? ORDER BY id", new String[]{String.valueOf(trackId)});
            while (c.moveToNext()) {
                double lat = c.getDouble(0), lon = c.getDouble(1);
                double ele = c.isNull(2) ? 0 : c.getDouble(2);
                String ts = c.getString(3);
                sb.append("    <trkpt lat=\"").append(lat).append("\" lon=\"").append(lon).append("\">")
                        .append("<ele>").append(ele).append("</ele>");
                if (ts != null && !ts.isEmpty()) sb.append("<time>").append(ts).append("</time>");
                sb.append("</trkpt>\n");
            }
            c.close();
            sb.append("  </trkseg></trk>\n</gpx>\n");

            File tmp = new File(activity.getCacheDir(), "EnduroLog_track_" + trackId + ".gpx");
            FileOutputStream fos = new FileOutputStream(tmp);
            fos.write(sb.toString().getBytes(StandardCharsets.UTF_8));
            fos.close();
            Uri uri = activity.saveToDownloads(tmp, "application/gpx+xml", "EnduroLog_track_" + trackId + ".gpx");
            tmp.delete();
            if (uri == null) return "{\"ok\":false,\"error\":\"Не удалось сохранить GPX\"}";
            shareUri(uri, "application/gpx+xml", "Экспорт GPX-трека");
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String pickGpxFile(int motorcycleId) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("*/*");
            intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/gpx+xml", "text/xml", "application/xml", "application/octet-stream"});
            activity.pickGpx(motorcycleId, intent);
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String hasBackgroundLocation() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            return activity.checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED ? "true" : "false";
        }
        return "true";
    }

    @JavascriptInterface
    public String getOfflineTilesInfo() {
        try {
            File dir = activity.getOfflineTilesDir();
            long[] stats = countFilesRecursive(dir);
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("files", stats[0]);
            o.put("bytes", stats[1]);
            o.put("mb", Math.round((stats[1] / (1024.0 * 1024.0)) * 10.0) / 10.0);
            return o.toString();
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    private long[] countFilesRecursive(File dir) {
        long files = 0; long bytes = 0;
        if (dir == null || !dir.exists()) return new long[]{0,0};
        File[] list = dir.listFiles();
        if (list == null) return new long[]{0,0};
        for (File f : list) {
            if (f.isDirectory()) { long[] s = countFilesRecursive(f); files += s[0]; bytes += s[1]; }
            else { files++; bytes += f.length(); }
        }
        return new long[]{files, bytes};
    }

    @JavascriptInterface
    public String clearOfflineTiles() {
        try {
            deleteRecursive(activity.getOfflineTilesDir());
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    private void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) for (File k : kids) deleteRecursive(k);
        }
        f.delete();
    }

    @JavascriptInterface
    public String downloadOfflineTiles(final String jsonBounds) {
        new Thread(new Runnable() {
            @Override public void run() { doDownloadOfflineTiles(jsonBounds); }
        }).start();
        return "{\"ok\":true,\"started\":true}";
    }

    private void doDownloadOfflineTiles(String jsonBounds) {
        final AtomicInteger done = new AtomicInteger(0);
        final AtomicInteger saved = new AtomicInteger(0);
        final AtomicInteger failed = new AtomicInteger(0);
        int total = 0;
        try {
            JSONObject b = new JSONObject(jsonBounds);
            final double south = b.optDouble("south", 0);
            final double west = b.optDouble("west", 0);
            final double north = b.optDouble("north", 0);
            final double east = b.optDouble("east", 0);
            final int minZ = Math.max(0, b.optInt("minZ", 11));
            final int maxZReq = Math.min(17, b.optInt("maxZ", 15));
            final int maxZ = Math.min(maxZReq, 14); // limit to 14 for speed/reliability
            final String activeLayer = b.optString("activeLayer", "all");

            final boolean includeTopo = b.optBoolean("topo", true) && ("all".equals(activeLayer) || "opentopo".equals(activeLayer));
            final boolean includeOsm = b.optBoolean("osm", true) && ("all".equals(activeLayer) || "osm".equals(activeLayer));
            final boolean includeEsri = b.optBoolean("esri", false) && ("all".equals(activeLayer) || "esriSat".equals(activeLayer));
            final boolean includeYandex = b.optBoolean("yandex", true) && ("all".equals(activeLayer) || "yandex".equals(activeLayer));
            final boolean includeYandexSat = b.optBoolean("yandexSat", false) && ("all".equals(activeLayer) || "yandexSat".equals(activeLayer));
            final boolean includeGoogleSat = b.optBoolean("googleSat", false) && ("all".equals(activeLayer) || "googleSat".equals(activeLayer));
            final boolean includeCyclosm = b.optBoolean("cyclosm", false) && ("all".equals(activeLayer) || "cyclosm".equals(activeLayer));
            final boolean includeEsriTopo = b.optBoolean("esriTopo", false) && ("all".equals(activeLayer) || "esriTopo".equals(activeLayer));

            java.util.ArrayList<int[]> tasks = new java.util.ArrayList<int[]>();
            for (int z = minZ; z <= maxZ && tasks.size() < 3000; z++) {
                int xMin = clampInt((int) Math.floor(lon2tile(west, z)), 0, (1 << z) - 1);
                int xMax = clampInt((int) Math.floor(lon2tile(east, z)), 0, (1 << z) - 1);
                int yMinStd = clampInt((int) Math.floor(lat2tile(north, z)), 0, (1 << z) - 1);
                int yMaxStd = clampInt((int) Math.floor(lat2tile(south, z)), 0, (1 << z) - 1);
                int yMinY = clampInt((int) Math.floor(lat2tileYandex(north, z)), 0, (1 << z) - 1);
                int yMaxY = clampInt((int) Math.floor(lat2tileYandex(south, z)), 0, (1 << z) - 1);
                for (int x = xMin; x <= xMax && tasks.size() < 3000; x++) {
                    if (includeTopo || includeOsm || includeEsri || includeGoogleSat || includeCyclosm || includeEsriTopo) {
                        for (int y = yMinStd; y <= yMaxStd && tasks.size() < 3000; y++) {
                            if (includeTopo) tasks.add(new int[]{0, z, x, y});
                            if (includeOsm && tasks.size() < 3000) tasks.add(new int[]{1, z, x, y});
                            if (includeEsri && tasks.size() < 3000) tasks.add(new int[]{4, z, x, y});
                            if (includeGoogleSat && tasks.size() < 3000) tasks.add(new int[]{5, z, x, y});
                            if (includeCyclosm && tasks.size() < 3000) tasks.add(new int[]{6, z, x, y});
                            if (includeEsriTopo && tasks.size() < 3000) tasks.add(new int[]{7, z, x, y});
                        }
                    }
                    if (includeYandex || includeYandexSat) {
                        for (int y = yMinY; y <= yMaxY && tasks.size() < 3000; y++) {
                            if (includeYandex && tasks.size() < 3000) tasks.add(new int[]{2, z, x, y});
                            if (includeYandexSat && tasks.size() < 3000) tasks.add(new int[]{3, z, x, y});
                        }
                    }
                }
            }
            total = tasks.size();
            final int totalF = total;
            postTileProgress(0, totalF, 0, 0, false, "");

            ExecutorService pool = Executors.newFixedThreadPool(6);
            for (int i = 0; i < tasks.size(); i++) {
                final int[] t = tasks.get(i);
                pool.execute(new Runnable() {
                    @Override public void run() {
                        try {
                            downloadOneTileTask(t, saved, failed);
                        } catch (Exception ignored) {
                            failed.incrementAndGet();
                        } finally {
                            int d = done.incrementAndGet();
                            if (d % 10 == 0 || d == totalF) {
                                postTileProgress(d, totalF, saved.get(), failed.get(), false, "");
                            }
                        }
                    }
                });
            }
            pool.shutdown();
            try { pool.awaitTermination(30, TimeUnit.MINUTES); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }

            try { saveOfflineRegionRecord(b, activeLayer, minZ, maxZ, saved.get()); } catch (Exception ignored) {}
            postTileProgress(done.get(), totalF, saved.get(), failed.get(), true, "");
        } catch (Exception e) {
            postTileProgress(done.get(), total, saved.get(), failed.get(), true, e.getMessage());
        }
    }

    private void downloadOneTileTask(int[] t, AtomicInteger saved, AtomicInteger failed) {
        String layer;
        String host;
        if (t[0] == 0) { layer = "opentopo"; host = "tile.opentopomap.org"; }
        else if (t[0] == 1) { layer = "osm"; host = "tile.openstreetmap.org"; }
        else if (t[0] == 2) { layer = "yandex_map"; host = "core-renderer-tiles.maps.yandex.net"; }
        else if (t[0] == 3) { layer = "yandex_sat"; host = "core-sat.maps.yandex.net"; }
        else if (t[0] == 5) { layer = "google_sat"; host = "mt1.google.com"; }
        else if (t[0] == 6) { layer = "cyclosm"; host = "a.tile-cyclosm.openstreetmap.fr"; }
        else if (t[0] == 7) { layer = "esri_topo"; host = "server.arcgisonline.com"; }
        else { layer = "esri"; host = "server.arcgisonline.com"; }
        int z = t[1], x = t[2], y = t[3];
        File f = new File(activity.getOfflineTilesDir(), layer + "/" + z + "/" + x + "/" + y + ".png");
        if (f.exists() && f.length() > 0) { saved.incrementAndGet(); return; }

        String tileUrl;
        if ("yandex_map".equals(layer)) {
            tileUrl = "https://core-renderer-tiles.maps.yandex.net/tiles?l=map&x=" + x + "&y=" + y + "&z=" + z + "&scale=1&lang=ru_RU";
        } else if ("yandex_sat".equals(layer)) {
            tileUrl = "https://core-sat.maps.yandex.net/tiles?l=sat&x=" + x + "&y=" + y + "&z=" + z + "&scale=1&lang=ru_RU";
        } else if ("esri".equals(layer)) {
            tileUrl = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/" + z + "/" + y + "/" + x;
        } else if ("esri_topo".equals(layer)) {
            tileUrl = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/" + z + "/" + y + "/" + x;
        } else if ("google_sat".equals(layer)) {
            tileUrl = "https://mt1.google.com/vt/lyrs=s&x=" + x + "&y=" + y + "&z=" + z;
        } else if ("cyclosm".equals(layer)) {
            tileUrl = "https://a.tile-cyclosm.openstreetmap.fr/cyclosm/" + z + "/" + x + "/" + y + ".png";
        } else {
            tileUrl = "https://" + host + "/" + z + "/" + x + "/" + y + ".png";
        }

        boolean ok = fetchTileToFile(tileUrl, f, host, 1);
        if (ok) saved.incrementAndGet();
        else failed.incrementAndGet();
    }

    private boolean fetchTileToFile(String tileUrl, File f, String host, int attempt) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(tileUrl).openConnection();
            c.setConnectTimeout(5000);
            c.setReadTimeout(5000);
            c.setRequestProperty("User-Agent", "EnduroLog/1.2.15-beta (ru.endurolog.app; offline-cache)");
            c.setRequestProperty("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8");
            c.setRequestProperty("Accept-Language", "ru-RU,ru;q=0.9,en;q=0.8");
            if (host != null && (host.contains("yandex.net") || host.contains("yandex.ru"))) {
                c.setRequestProperty("Referer", "https://yandex.ru/maps/");
            } else if (host != null && host.contains("arcgisonline.com")) {
                c.setRequestProperty("Referer", "https://www.arcgis.com/");
            } else {
                c.setRequestProperty("Referer", "https://www.openstreetmap.org/");
            }
            int code = c.getResponseCode();
            if (code == 429 && attempt <= 1) {
                try { c.disconnect(); } catch (Exception ignored) {}
                c = null;
                try { Thread.sleep(350); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); return false; }
                return fetchTileToFile(tileUrl, f, host, attempt + 1);
            }
            if (code == 200) {
                File parent = f.getParentFile();
                if (parent != null && !parent.exists()) parent.mkdirs();
                InputStream in = c.getInputStream();
                FileOutputStream fos = new FileOutputStream(f);
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) fos.write(buf, 0, n);
                fos.close();
                in.close();
                return f.length() > 0;
            }
            return false;
        } catch (Exception e) {
            return false;
        } finally {
            if (c != null) try { c.disconnect(); } catch (Exception ignored) {}
        }
    }

    private double lat2tileYandex(double lat, int zoom) {
        double e = 0.0818191908426;
        double rad = Math.toRadians(Math.max(-85.0, Math.min(85.0, lat)));
        double esin = e * Math.sin(rad);
        double yMerc = Math.log(Math.tan(Math.PI / 4.0 + rad / 2.0) * Math.pow((1 - esin) / (1 + esin), e / 2.0));
        return (1.0 - yMerc / Math.PI) / 2.0 * (1 << zoom);
    }

    private void saveOfflineRegionRecord(JSONObject b, String activeLayer, int minZ, int maxZ, int tilesSaved) {
        try {
            SQLiteDatabase w = dbHelper.getWritableDatabase();
            double south = b.optDouble("south", 0);
            double west = b.optDouble("west", 0);
            double north = b.optDouble("north", 0);
            double east = b.optDouble("east", 0);
            double cLat = (south + north) / 2.0;
            double cLon = (west + east) / 2.0;
            String layerLabel = layerLabel(activeLayer);
            String name = layerLabel + " • " + String.format(Locale.US, "%.2f, %.2f", cLat, cLon);
            android.content.ContentValues cv = new android.content.ContentValues();
            cv.put("name", name);
            cv.put("layer_id", activeLayer == null ? "all" : activeLayer);
            cv.put("min_lat", south);
            cv.put("min_lon", west);
            cv.put("max_lat", north);
            cv.put("max_lon", east);
            cv.put("min_zoom", minZ);
            cv.put("max_zoom", maxZ);
            cv.put("zoom_range", minZ + "-" + maxZ);
            cv.put("tiles_count", tilesSaved);
            long bytes = tilesSaved * 20L * 1024L;
            cv.put("size_bytes", bytes);
            cv.put("size_mb", Math.round((bytes / (1024.0 * 1024.0)) * 10.0) / 10.0);
            cv.put("created_at", new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(new Date()));
            w.insert("offline_regions", null, cv);
        } catch (Exception ignored) {}
    }

    private String layerLabel(String id) {
        if ("opentopo".equals(id)) return "Рельеф";
        if ("cyclosm".equals(id)) return "Топо (CyclOSM)";
        if ("esriTopo".equals(id) || "esri_topo".equals(id)) return "ESRI Топо";
        if ("enduroVector".equals(id)) return "Enduro Вектор";
        if ("enduroTactical".equals(id) || "enduro_tactical".equals(id)) return "Enduro Тактика";
        if ("osm".equals(id)) return "OSM";
        if ("esriSat".equals(id) || "esri".equals(id)) return "ESRI Спутник";
        if ("googleSat".equals(id) || "google_sat".equals(id)) return "Google Спутник";
        if ("yandex".equals(id) || "yandex_map".equals(id)) return "Я.Схема";
        if ("yandexSat".equals(id) || "yandex_sat".equals(id)) return "Я.Спутник";
        return "Карта";
    }

    @JavascriptInterface
    public String getOfflineRegions() {
        try {
            SQLiteDatabase r = dbHelper.getReadableDatabase();
            org.json.JSONArray arr = new org.json.JSONArray();
            Cursor c = r.rawQuery("SELECT id,name,layer_id,min_lat,min_lon,max_lat,max_lon,min_zoom,max_zoom,tiles_count,size_bytes,created_at FROM offline_regions ORDER BY id DESC", null);
            while (c.moveToNext()) {
                JSONObject o = new JSONObject();
                o.put("id", c.getInt(0));
                o.put("name", c.getString(1));
                o.put("layer_id", c.getString(2));
                o.put("min_lat", c.getDouble(3));
                o.put("min_lon", c.getDouble(4));
                o.put("max_lat", c.getDouble(5));
                o.put("max_lon", c.getDouble(6));
                o.put("min_zoom", c.getInt(7));
                o.put("max_zoom", c.getInt(8));
                o.put("tiles_count", c.getInt(9));
                long bytes = c.getLong(10);
                if (bytes <= 0) bytes = c.getInt(9) * 20L * 1024L;
                o.put("size_bytes", bytes);
                o.put("size_mb", Math.round((bytes / (1024.0 * 1024.0)) * 10.0) / 10.0);
                o.put("created_at", c.getString(11));
                arr.put(o);
            }
            c.close();
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("regions", arr);
            return out.toString();
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    @JavascriptInterface
    public String deleteOfflineRegion(int id) {
        try {
            SQLiteDatabase w = dbHelper.getWritableDatabase();
            Cursor c = w.rawQuery("SELECT layer_id,min_lat,min_lon,max_lat,max_lon,min_zoom,max_zoom FROM offline_regions WHERE id=?", new String[]{String.valueOf(id)});
            if (c.moveToFirst()) {
                String layerId = c.getString(0);
                double south = c.getDouble(1), west = c.getDouble(2), north = c.getDouble(3), east = c.getDouble(4);
                int minZ = c.getInt(5), maxZ = c.getInt(6);
                c.close();
                deleteRegionTiles(layerId, south, west, north, east, minZ, maxZ);
            } else { c.close(); }
            w.delete("offline_regions", "id=?", new String[]{String.valueOf(id)});
            return "{\"ok\":true}";
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    private void deleteRegionTiles(String layerId, double south, double west, double north, double east, int minZ, int maxZ) {
        try {
            java.util.ArrayList<String> layers = new java.util.ArrayList<String>();
            if ("opentopo".equals(layerId)) layers.add("opentopo");
            else if ("cyclosm".equals(layerId)) layers.add("cyclosm");
            else if ("esriTopo".equals(layerId) || "esri_topo".equals(layerId)) layers.add("esri_topo");
            else if ("enduroTactical".equals(layerId) || "enduro_tactical".equals(layerId)) layers.add("opentopo");
            else if ("osm".equals(layerId)) layers.add("osm");
            else if ("esriSat".equals(layerId) || "esri".equals(layerId)) layers.add("esri");
            else if ("googleSat".equals(layerId) || "google_sat".equals(layerId)) layers.add("google_sat");
            else if ("yandex".equals(layerId) || "yandex_map".equals(layerId)) layers.add("yandex_map");
            else if ("yandexSat".equals(layerId) || "yandex_sat".equals(layerId)) layers.add("yandex_sat");
            else { layers.add("opentopo"); layers.add("cyclosm"); layers.add("esri_topo"); layers.add("osm"); layers.add("esri"); layers.add("google_sat"); layers.add("yandex_map"); layers.add("yandex_sat"); }
            for (int z = minZ; z <= maxZ; z++) {
                int xMin = clampInt((int)Math.floor(lon2tile(west, z)), 0, (1<<z)-1);
                int xMax = clampInt((int)Math.floor(lon2tile(east, z)), 0, (1<<z)-1);
                int yMinStd = clampInt((int)Math.floor(lat2tile(north, z)), 0, (1<<z)-1);
                int yMaxStd = clampInt((int)Math.floor(lat2tile(south, z)), 0, (1<<z)-1);
                int yMinY = clampInt((int)Math.floor(lat2tileYandex(north, z)), 0, (1<<z)-1);
                int yMaxY = clampInt((int)Math.floor(lat2tileYandex(south, z)), 0, (1<<z)-1);
                for (String layer : layers) {
                    boolean yandex = layer.startsWith("yandex");
                    int yMin = yandex ? yMinY : yMinStd;
                    int yMax = yandex ? yMaxY : yMaxStd;
                    for (int x = xMin; x <= xMax; x++) {
                        for (int y = yMin; y <= yMax; y++) {
                            File f = new File(activity.getOfflineTilesDir(), layer + "/" + z + "/" + x + "/" + y + ".png");
                            if (f.exists()) f.delete();
                        }
                    }
                }
            }
        } catch (Exception ignored) {}
    }
    private void postTileProgress(int done, int total, int saved, int failed, boolean finished, String error) {
        try {
            final String js = "(function(){try{window.onTileDownloadProgress&&window.onTileDownloadProgress("
                    + done + "," + total + "," + saved + "," + failed + "," + (finished ? "true" : "false") + ","
                    + JSONObject.quote(error == null ? "" : error) + ");}catch(e){}})()";
            activity.runOnUiThread(new Runnable() { @Override public void run() { try { activity.webViewForLocation().evaluateJavascript(js, null); } catch (Exception ignored) {} } });
        } catch (Exception ignored) {}
    }

    private static double lon2tile(double lon, int z) { return (lon + 180.0) / 360.0 * (1 << z); }
    private static double lat2tile(double lat, int z) {
        double latRad = Math.toRadians(lat);
        return (1.0 - Math.log(Math.tan(latRad) + 1.0 / Math.cos(latRad)) / Math.PI) / 2.0 * (1 << z);
    }
    private static int clampInt(int v, int min, int max) { return Math.max(min, Math.min(max, v)); }
    private static byte[] readAllBytesBridge(InputStream in) throws Exception {
        java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[8192]; int r;
        while ((r = in.read(buf)) != -1) bos.write(buf, 0, r);
        return bos.toByteArray();
    }

    @JavascriptInterface
    public String hasTrackingPermissions() {
        return activity.hasLocationPermission() ? "true" : "false";
    }

    @JavascriptInterface
    public String requestTrackingPermissions() {
        try { activity.requestTrackingPermissions(); return "{\"ok\":true}"; }
        catch (Exception e) { return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}"; }
    }

    /**
     * Native geolocation (v0.4.9-style working chain).
     * Coordinates are pushed into window.updateUserLocation(lat, lon, acc).
     */
    @JavascriptInterface
    public void getCurrentLocation() {
        if (!activity.hasLocationPermission()) {
            // Requests permissions and retries "locate" in onRequestPermissionsResult.
            activity.requestLocateMe();
            return;
        }
        activity.runOnUiThread(new Runnable() {
            @Override public void run() { fetchCurrentLocation(); }
        });
    }

    private LocationListener singleFixListener = null;
    private final Runnable singleFixTimeout = new Runnable() {
        @Override public void run() {
            try {
                if (singleFixListener != null) {
                    LocationManager lm = (LocationManager) activity.getSystemService(Context.LOCATION_SERVICE);
                    if (lm != null) lm.removeUpdates(singleFixListener);
                }
            } catch (Exception ignored) {}
            singleFixListener = null;
        }
    };

    private void fetchCurrentLocation() {
        try {
            if (!activity.hasLocationPermission()) {
                activity.requestLocateMe();
                return;
            }
            final LocationManager lm = (LocationManager) activity.getSystemService(Context.LOCATION_SERVICE);
            if (lm == null) { sendLocationError("Геолокация недоступна на устройстве"); return; }

            // 1) Freshest last known location from GPS / NETWORK / PASSIVE (+ FUSED on API 31+).
            Location best = null;
            String[] providers;
            if (Build.VERSION.SDK_INT >= 31) {
                providers = new String[] { LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER, LocationManager.FUSED_PROVIDER };
            } else {
                providers = new String[] { LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER, "fused" };
            }
            for (String p : providers) {
                try {
                    Location l = lm.getLastKnownLocation(p);
                    if (l == null) continue;
                    if (best == null || l.getTime() > best.getTime()) best = l;
                } catch (SecurityException ignored) {
                } catch (Exception ignored) {}
            }
            if (best != null) {
                sendLocation(best); // immediate
            }

            boolean gpsEnabled = false;
            boolean netEnabled = false;
            try { gpsEnabled = lm.isProviderEnabled(LocationManager.GPS_PROVIDER); } catch (Exception ignored) {}
            try { netEnabled = lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER); } catch (Exception ignored) {}
            if (!gpsEnabled && !netEnabled) {
                if (best == null) sendLocationError("Включите геолокацию (GPS) в шторке телефона");
                return;
            }

            // 2) Request fresh fix and auto-remove after 10 seconds.
            if (singleFixListener != null) {
                try { lm.removeUpdates(singleFixListener); } catch (Exception ignored) {}
                singleFixListener = null;
            }
            try { new Handler(Looper.getMainLooper()).removeCallbacks(singleFixTimeout); } catch (Exception ignored) {}

            singleFixListener = new LocationListener() {
                @Override public void onLocationChanged(Location location) {
                    if (location == null) return;
                    try { lm.removeUpdates(this); } catch (Exception ignored) {}
                    try { new Handler(Looper.getMainLooper()).removeCallbacks(singleFixTimeout); } catch (Exception ignored) {}
                    singleFixListener = null;
                    sendLocation(location);
                }
            };

            boolean requested = false;
            // Prefer modern one-shot on API 30+ for fast/reliable fix, but keep listener fallback.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                try {
                    String provider = gpsEnabled ? LocationManager.GPS_PROVIDER : LocationManager.NETWORK_PROVIDER;
                    lm.getCurrentLocation(provider, null, activity.getMainExecutor(), new java.util.function.Consumer<Location>() {
                        @Override public void accept(Location location) {
                            if (location == null) return;
                            sendLocation(location);
                        }
                    });
                    requested = true;
                } catch (Exception ignored) {}
                // also request from the other enabled provider for quicker result
                try {
                    if (gpsEnabled && netEnabled) {
                        lm.getCurrentLocation(LocationManager.NETWORK_PROVIDER, null, activity.getMainExecutor(), new java.util.function.Consumer<Location>() {
                            @Override public void accept(Location location) {
                                if (location == null) return;
                                sendLocation(location);
                            }
                        });
                        requested = true;
                    }
                } catch (Exception ignored) {}
            }

            try {
                if (gpsEnabled) {
                    lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 0L, 0f, singleFixListener, Looper.getMainLooper());
                    requested = true;
                }
            } catch (Exception ignored) {}
            try {
                if (netEnabled) {
                    lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 0L, 0f, singleFixListener, Looper.getMainLooper());
                    requested = true;
                }
            } catch (Exception ignored) {}

            if (!requested) {
                singleFixListener = null;
                if (best == null) sendLocationError("Не удалось запросить геолокацию");
                return;
            }

            new Handler(Looper.getMainLooper()).postDelayed(singleFixTimeout, 10000L);
        } catch (SecurityException e) {
            sendLocationError("Доступ к геолокации запрещён: " + e.getMessage());
        } catch (Exception e) {
            sendLocationError("Ошибка геолокации: " + e.getMessage());
        }
    }

    private void sendLocation(Location loc) {
        if (loc == null) return;
        final double lat = loc.getLatitude();
        final double lon = loc.getLongitude();
        final float acc = loc.getAccuracy();
        final String js = "javascript:(function(){try{window.updateUserLocation && window.updateUserLocation("
                + String.format(Locale.US, "%.7f", lat) + ","
                + String.format(Locale.US, "%.7f", lon) + ","
                + String.format(Locale.US, "%.1f", acc) + ");}catch(e){}})()";
        try {
            activity.runOnUiThread(() -> {
                try {
                    if (webView != null) webView.evaluateJavascript(js, null);
                } catch (Exception e) {
                    try { if (webView != null) webView.loadUrl(js); } catch (Exception ignored) {}
                }
            });
        } catch (Exception ignored) {}
    }

    private void sendLocationError(String msg) {
        final String err = msg == null ? "" : msg.replace("'", "\\'").replace("\n", " ");
        final String js = "(function(){try{window.onLocationError && window.onLocationError('" + err + "');}catch(e){}})()";
        try {
            activity.runOnUiThread(() -> {
                try {
                    if (webView != null) webView.evaluateJavascript(js, null);
                } catch (Exception e) {
                    try { if (webView != null) webView.loadUrl("javascript:" + js); } catch (Exception ignored) {}
                }
            });
        } catch (Exception ignored) {}
    }

    @JavascriptInterface
    public String setBleSensor(int motorcycleId, String mac) {
        try {
            android.content.ContentValues v = new android.content.ContentValues();
            String m = mac == null ? "" : mac.trim();
            if (m.isEmpty()) {
                v.putNull("ble_sensor_mac");
            } else {
                v.put("ble_sensor_mac", m);
            }
            // Keep last sync/battery when changing MAC? only clear on unbind
            if (m.isEmpty()) {
                v.putNull("ble_last_sync");
                v.putNull("ble_battery");
            }
            db().update("motorcycles", v, "id=?", new String[]{String.valueOf(motorcycleId)});
            return "{\"ok\":true}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    @JavascriptInterface
    public String getBleStatus() {
        try {
            return activity.getBleStatusJson();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    @JavascriptInterface
    public String startBleScan(int seconds) {
        try {
            return activity.startBleScanFromWeb(seconds);
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    @JavascriptInterface
    public String stopBleScan() {
        try {
            activity.stopBleScan(false);
            return "{\"ok\":true}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    @JavascriptInterface
    public String syncBleNow(int motorcycleId) {
        try {
            return activity.syncBleNowForMoto(motorcycleId);
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    @JavascriptInterface
    public String getBleScanResults() {
        try {
            return activity.getBleScanResultsJson();
        } catch (Exception e) {
            return "[]";
        }
    }

    @JavascriptInterface
    public String startBleLiveRead(int motorcycleId, int seconds) {
        try {
            return activity.startBleLiveReadForMoto(motorcycleId, seconds);
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    @JavascriptInterface
    public String isBleAvailable() {
        try {
            return activity.isBleAvailable() ? "true" : "false";
        } catch (Exception e) { return "false"; }
    }

    @JavascriptInterface
    public String importZipBase64(String base64) {
        try {
            byte[] bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
            File tmp = new File(activity.getCacheDir(), "import_" + System.currentTimeMillis() + ".zip");
            FileOutputStream fos = new FileOutputStream(tmp);
            fos.write(bytes);
            fos.close();
            String res = importZipFile(tmp);
            tmp.delete();
            return res;
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + esc(e.getMessage()) + "\"}";
        }
    }

    private String pathToUri(String path) { return pathToUriStatic(path); }
    private static String pathToUriStatic(String path) {
        if (path == null || path.isEmpty()) return "";
        if (path.startsWith("file://") || path.startsWith("content://")) return path;
        return "file://" + path;
    }

    private String esc(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "");
    }
}
