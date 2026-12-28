package ru.endurolog.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.Manifest;
import android.app.Service;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.location.LocationProvider;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.widget.RemoteViews;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

public class TrackRecordingService extends Service {
    public static final String CHANNEL_ID = "endurolog_gps_track";
    public static final String PREFS = "endurolog_track_state";
    public static final String ACTION_START = "ru.endurolog.app.TRACK_START";
    public static final String ACTION_PAUSE = "ru.endurolog.app.TRACK_PAUSE";
    public static final String ACTION_RESUME = "ru.endurolog.app.TRACK_RESUME";
    public static final String ACTION_TOGGLE_PAUSE = "ru.endurolog.app.TRACK_TOGGLE_PAUSE";
    public static final String ACTION_STOP = "ru.endurolog.app.TRACK_STOP";
    public static final String ACTION_DISCARD = "ru.endurolog.app.TRACK_DISCARD";
    public static final String EXTRA_MOTORCYCLE_ID = "motorcycle_id";

    private static final int NOTIF_ID = 4201;
    private static volatile boolean pendingAdoptActiveTrack = false;

    private LocationManager locationManager;
    private DBHelper dbHelper;
    private SQLiteDatabase db; // single shared connection for the whole service lifetime
    private long currentTrackId = -1;
    private long startedMs = 0;
    private long pausedMs = 0;
    private long pausedAccumMs = 0;
    private boolean recording = false;
    private boolean paused = false;

    private double distanceM = 0;
    private double elevationGainM = 0;
    private double maxSpeedKmh = 0;
    private double currentSpeedKmh = 0;
    private double speedSum = 0;
    private int speedCount = 0;
    private Double lastLat = null;
    private Double lastLon = null;
    private Double lastEle = null;
    private long lastFixMs = 0;
    private long lastGpsLostLogMs = 0;
    private long lastGpsRejectLogMs = 0;
    private int tickCount = 0;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable tickRunnable = new Runnable() {
        @Override public void run() {
            if (recording) {
                tickCount++;
                if (tickCount % 30 == 0) BetaLogger.logMemory("TrackService");
                if (!paused && lastFixMs > 0) {
                    long now = System.currentTimeMillis();
                    long silentMs = now - lastFixMs;
                    if (silentMs > 15000 && now - lastGpsLostLogMs > 15000) {
                        BetaLogger.log("GPS", "fix lost: no location for " + (silentMs / 1000L) + "s");
                        lastGpsLostLogMs = now;
                    }
                }
                updateNotification();
                handler.postDelayed(this, 1000);
            }
        }
    };

    private final LocationListener locationListener = new LocationListener() {
        @Override
        public void onLocationChanged(Location location) {
            if (location == null || !recording || paused) return;
            // Filter gross jumps: accuracy > 35 m
            if (location.getAccuracy() > 35f) {
                long now = System.currentTimeMillis();
                if (now - lastGpsRejectLogMs > 5000) {
                    BetaLogger.log("GPS", "fix rejected: accuracy=" + location.getAccuracy() + "m provider=" + location.getProvider());
                    lastGpsRejectLogMs = now;
                }
                return;
            }
            long now = System.currentTimeMillis();
            if (lastFixMs > 0 && now - lastFixMs > 15000) {
                BetaLogger.log("GPS", "signal restored after " + ((now - lastFixMs) / 1000L) + "s");
            }
            lastFixMs = now;
            appendLocation(location);
        }
        @Override public void onStatusChanged(String provider, int status, Bundle extras) {
            if (status != LocationProvider.AVAILABLE && recording) {
                BetaLogger.log("GPS", "status changed provider=" + provider + " status=" + status);
            }
        }
        @Override public void onProviderEnabled(String provider) {
            if (recording) BetaLogger.log("GPS", "provider enabled=" + provider);
        }
        @Override public void onProviderDisabled(String provider) {
            if (recording) BetaLogger.log("GPS", "signal lost: provider disabled=" + provider);
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        BetaLogger.installCrashHandler(this);
        BetaLogger.log("TrackService", "onCreate");
        dbHelper = new DBHelper(this);
        locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        loadPersistedState();
        BetaLogger.log("TrackService", "state loaded: recording=" + recording + " paused=" + paused + " trackId=" + currentTrackId);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Channel MUST exist before startForeground on API 26+.
        createChannel();
        try {
            // v1.2.14: явно указываем тип foreground-сервиса (location) — требование Android 14.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIF_ID, buildNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            } else {
                startForeground(NOTIF_ID, buildNotification());
            }
            clearServiceError();
        } catch (SecurityException e) {
            setServiceError("Недостаточно разрешений для фоновой записи GPS: " + e.getMessage());
            try { stopSelf(); } catch (Exception ignored) {}
            return START_NOT_STICKY;
        } catch (Exception e) {
            setServiceError("Не удалось запустить сервис записи: " + e.getMessage());
            try { stopSelf(); } catch (Exception ignored) {}
            return START_NOT_STICKY;
        }

        String action = intent == null ? null : intent.getAction();
        if (pendingAdoptActiveTrack) {
            pendingAdoptActiveTrack = false;
            loadPersistedState();
            BetaLogger.log("TrackService", "reloaded adopted state: recording=" + recording + " trackId=" + currentTrackId);
        }
        BetaLogger.log("TrackService", "onStartCommand action=" + action + " recording=" + recording + " paused=" + paused);
        if (ACTION_START.equals(action)) {
            int motoId = intent.getIntExtra(EXTRA_MOTORCYCLE_ID, 0);
            startNewTrack(motoId);
        } else if (ACTION_PAUSE.equals(action)) {
            pause();
        } else if (ACTION_RESUME.equals(action)) {
            resume();
        } else if (ACTION_TOGGLE_PAUSE.equals(action)) {
            if (paused) resume(); else pause();
        } else if (ACTION_STOP.equals(action)) {
            stopAndSave();
            stopForegroundCompat();
            stopSelf();
            return START_NOT_STICKY;
        } else if (ACTION_DISCARD.equals(action)) {
            discardTrack();
            stopForegroundCompat();
            stopSelf();
            return START_NOT_STICKY;
        }
        ensureTicker();
        updateNotification();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        BetaLogger.log("TrackService", "onDestroy recording=" + recording + " paused=" + paused);
        BetaLogger.logMemory("TrackService");
        handler.removeCallbacks(tickRunnable);
        try { if (locationManager != null) locationManager.removeUpdates(locationListener); } catch (Exception ignored) {}
        persistState();
        if (db != null) {
            try { db.close(); } catch (Exception ignored) {}
            db = null;
            BetaLogger.log("SQLite", "service DB connection closed");
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    /** One shared SQLite connection; opened once, never per GPS point. */
    private SQLiteDatabase database() {
        if (db == null || !db.isOpen()) {
            db = dbHelper.getWritableDatabase();
            BetaLogger.log("SQLite", "service DB connection opened");
        }
        return db;
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Запись GPS-трека", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("Постоянное уведомление во время записи маршрута");
        ch.setShowBadge(false);
        ch.enableVibration(false);
        ch.setSound(null, null);
        nm.createNotificationChannel(ch);
    }

    private PendingIntent servicePendingIntent(String action, int reqCode) {
        Intent i = new Intent(this, TrackRecordingService.class);
        i.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        // For service actions on O+ we still deliver via startService/startForegroundService; use getService where possible.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return PendingIntent.getForegroundService(this, reqCode, i, flags);
        }
        return PendingIntent.getService(this, reqCode, i, flags);
    }

    private PendingIntent activityPendingIntent() {
        Intent open = new Intent(this, MainActivity.class);
        open.setAction("ru.endurolog.OPEN_NAVIGATOR");
        open.putExtra("open_navigator", true);
        open.setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(this, 777, open, flags);
    }

    private Notification buildNotification() {
        String status = !recording ? "ГОТОВ К ЗАПИСИ" : (paused ? "❚❚ ПАУЗА" : "● ЗАПИСЬ ТРЕКА");
        String dist = String.format(Locale.US, "%.2f км", distanceM / 1000.0);
        String timer = formatDuration(elapsedSec());
        String speed = String.format(Locale.US, "%.0f км/ч", Math.max(0, currentSpeedKmh));

        RemoteViews rv = new RemoteViews(getPackageName(), R.layout.notification_track);
        rv.setTextViewText(R.id.notif_status, status);
        rv.setTextViewText(R.id.notif_distance, dist);
        rv.setTextViewText(R.id.notif_timer, timer);
        rv.setTextViewText(R.id.notif_speed, speed);
        int statusColor = !recording ? 0xFF9A9A92 : (paused ? 0xFFB58938 : 0xFFFF1744);
        rv.setTextColor(R.id.notif_status, statusColor);
        rv.setTextColor(R.id.notif_timer, paused ? 0xFFB58938 : 0xFFE85D04);
        try { rv.setOnClickPendingIntent(R.id.notif_root_container, activityPendingIntent()); } catch (Exception ignored) {}

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) b = new Notification.Builder(this, CHANNEL_ID);
        else b = new Notification.Builder(this);
        b.setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setContentTitle("EnduroLog: Запись GPS-трека")
                .setContentText(status + " • " + dist + " • " + timer)
                .setOngoing(recording)
                .setOnlyAlertOnce(true)
                .setContentIntent(activityPendingIntent());

        // Custom content
        b.setCustomContentView(rv);
        b.setCustomBigContentView(rv);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        }

        if (recording) {
            String pauseLabel = paused ? "ПРОДОЛЖИТЬ" : "ПАУЗА";
            String pauseAction = paused ? ACTION_RESUME : ACTION_PAUSE;
            b.addAction(new Notification.Action.Builder(0, pauseLabel, servicePendingIntent(pauseAction, 4202)).build());
            b.addAction(new Notification.Action.Builder(0, "СТОП", servicePendingIntent(ACTION_STOP, 4203)).build());
        }
        return b.build();
    }

    private void updateNotification() {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            nm.notify(NOTIF_ID, buildNotification());
        } catch (Exception ignored) {}
    }

    private void ensureTicker() {
        handler.removeCallbacks(tickRunnable);
        if (recording) handler.postDelayed(tickRunnable, 1000);
    }

    private void stopForegroundCompat() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(Service.STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Exception ignored) {}
    }

    private void startNewTrack(int motoId) {
        try {
            SQLiteDatabase db = database();
            ContentValues v = new ContentValues();
            v.put("motorcycle_id", motoId > 0 ? motoId : null);
            v.put("name", "Трек " + new SimpleDateFormat("dd.MM.yyyy HH:mm", Locale.US).format(new Date()));
            v.put("started_at", nowIso());
            v.put("finished_at", (String) null);
            v.put("distance_km", 0);
            v.put("duration_sec", 0);
            v.put("max_speed_kmh", 0);
            v.put("avg_speed_kmh", 0);
            v.put("elevation_gain_m", 0);
            v.put("is_imported", 0);
            currentTrackId = db.insert("tracks", null, v);
        } catch (Exception e) {
            BetaLogger.log("SQLite", "startNewTrack insert failed: " + e);
            currentTrackId = -1;
        }
        startedMs = System.currentTimeMillis();
        pausedAccumMs = 0;
        pausedMs = 0;
        recording = true;
        paused = false;
        distanceM = 0; elevationGainM = 0; maxSpeedKmh = 0; currentSpeedKmh = 0; speedSum = 0; speedCount = 0;
        lastLat = null; lastLon = null; lastEle = null;
        requestUpdates();
        persistState();
        ensureTicker();
        BetaLogger.log("Track", "start motoId=" + motoId + " trackId=" + currentTrackId);
    }

    private void loadPersistedState() {
        try {
            android.content.SharedPreferences sp = getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            recording = sp.getBoolean("recording", false);
            paused = sp.getBoolean("paused", false);
            currentTrackId = sp.getLong("trackId", -1);
            distanceM = sp.getFloat("distanceKm", 0) * 1000.0;
            elevationGainM = sp.getFloat("elevationGainM", 0);
            maxSpeedKmh = sp.getFloat("maxSpeedKmh", 0);
            currentSpeedKmh = sp.getFloat("currentSpeedKmh", 0);
            speedSum = 0; speedCount = 0;
            startedMs = sp.getLong("startedMs", 0);
            pausedAccumMs = sp.getLong("pausedAccumMs", 0);
            pausedMs = sp.getLong("pausedMs", 0);
            String lat = sp.getString("lastLat", "");
            String lon = sp.getString("lastLon", "");
            try { lastLat = (lat == null || lat.isEmpty()) ? null : Double.valueOf(lat); } catch (Exception ignored) { lastLat = null; }
            try { lastLon = (lon == null || lon.isEmpty()) ? null : Double.valueOf(lon); } catch (Exception ignored) { lastLon = null; }
        } catch (Exception ignored) {}
    }

    private void requestUpdates() {
        if (locationManager == null) return;
        boolean fine = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean coarse = checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (!fine && !coarse) {
            setServiceError("Геолокация не разрешена. Выдайте доступ к местоположению и нажмите «СТАРТ ЗАПИСИ» снова.");
            return;
        }
        clearServiceError();
        try {
            locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 3000L, 10f, locationListener);
        } catch (SecurityException e) {
            setServiceError("Доступ к GPS запрещён: " + e.getMessage());
            try { locationManager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 3000L, 10f, locationListener); }
            catch (SecurityException e2) { setServiceError("Доступ к геолокации запрещён: " + e2.getMessage()); }
            catch (Exception ignored) {}
        } catch (Exception e) {
            try { locationManager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 3000L, 10f, locationListener); }
            catch (Exception ignored) {}
        }
    }

    private void pause() {
        if (!recording || paused) return;
        paused = true;
        pausedMs = System.currentTimeMillis();
        currentSpeedKmh = 0;
        try { if (locationManager != null) locationManager.removeUpdates(locationListener); } catch (Exception ignored) {}
        persistState();
        updateNotification();
        BetaLogger.log("Track", "pause trackId=" + currentTrackId);
    }

    private void resume() {
        if (!recording || !paused) return;
        pausedAccumMs += System.currentTimeMillis() - pausedMs;
        pausedMs = 0;
        paused = false;
        requestUpdates();
        persistState();
        ensureTicker();
        updateNotification();
        BetaLogger.log("Track", "resume trackId=" + currentTrackId + " pausedAccumMs=" + pausedAccumMs);
    }

    private void stopAndSave() {
        if (recording && paused) {
            pausedAccumMs += System.currentTimeMillis() - pausedMs;
            pausedMs = 0;
        }
        long fallbackDurationSec = Math.max(0, (System.currentTimeMillis() - startedMs - pausedAccumMs) / 1000L);
        long durationSec = fallbackDurationSec;
        String finishedIso = nowIso();
        SQLiteDatabase db = null;
        Cursor trackCur = null;
        Cursor pointCur = null;
        try {
            if (currentTrackId > 0) {
                db = database();
                ContentValues fin = new ContentValues();
                fin.put("finished_at", finishedIso);
                db.update("tracks", fin, "id=?", new String[]{String.valueOf(currentTrackId)});

                String startedIso = null;
                String savedFinishedIso = finishedIso;
                trackCur = db.rawQuery("SELECT started_at, finished_at FROM tracks WHERE id=?", new String[]{String.valueOf(currentTrackId)});
                if (trackCur.moveToNext()) {
                    startedIso = trackCur.getString(0);
                    String dbFinished = trackCur.getString(1);
                    if (dbFinished != null && !dbFinished.trim().isEmpty()) savedFinishedIso = dbFinished;
                }
                trackCur.close();
                trackCur = null;

                long startMs = parseIsoMs(startedIso);
                long finishMs = parseIsoMs(savedFinishedIso);
                if (startMs <= 0) startMs = startedMs;
                if (finishMs <= 0) finishMs = System.currentTimeMillis();
                durationSec = Math.max(0, (finishMs - startMs - pausedAccumMs) / 1000L);

                double dbDistanceM = 0;
                double dbElevationGainM = 0;
                double dbMaxSpeedKmh = 0;
                Double prevLat = null;
                Double prevLon = null;
                Double prevEle = null;
                int pointCount = 0;
                pointCur = db.rawQuery("SELECT lat, lon, ele, speed, timestamp FROM track_points WHERE track_id = ? ORDER BY id", new String[]{String.valueOf(currentTrackId)});
                while (pointCur.moveToNext()) {
                    double lat = pointCur.getDouble(0);
                    double lon = pointCur.getDouble(1);
                    double ele = pointCur.isNull(2) ? 0 : pointCur.getDouble(2);
                    double speed = pointCur.isNull(3) ? 0 : pointCur.getDouble(3);
                    pointCount++;
                    if (prevLat != null && prevLon != null) {
                        float[] res = new float[1];
                        try { android.location.Location.distanceBetween(prevLat, prevLon, lat, lon, res); } catch (Exception ignored) {}
                        float segM = res[0];
                        // Same spike filter as live recording: ignore impossible jumps > 500 m.
                        if (segM <= 500f) {
                            dbDistanceM += segM;
                            if (prevEle != null && ele > prevEle) dbElevationGainM += (ele - prevEle);
                        }
                    }
                    prevLat = lat;
                    prevLon = lon;
                    prevEle = ele;
                    if (speed > dbMaxSpeedKmh) dbMaxSpeedKmh = speed;
                }
                pointCur.close();
                pointCur = null;

                double finalDistanceKm = Math.round((dbDistanceM / 1000.0) * 100.0) / 100.0;
                double finalElevationGain = Math.round(dbElevationGainM);
                double finalMaxSpeed = Math.round(dbMaxSpeedKmh * 10.0) / 10.0;
                double finalAvg = durationSec > 0 ? Math.round((finalDistanceKm / (durationSec / 3600.0)) * 10.0) / 10.0 : 0;
                ContentValues v = new ContentValues();
                v.put("finished_at", savedFinishedIso);
                v.put("distance_km", finalDistanceKm);
                v.put("duration_sec", durationSec);
                v.put("max_speed_kmh", finalMaxSpeed);
                v.put("avg_speed_kmh", finalAvg);
                v.put("elevation_gain_m", finalElevationGain);
                db.update("tracks", v, "id=?", new String[]{String.valueOf(currentTrackId)});

                distanceM = dbDistanceM;
                elevationGainM = dbElevationGainM;
                maxSpeedKmh = dbMaxSpeedKmh;
                BetaLogger.log("Track", "finalized from SQLite: trackId=" + currentTrackId + " points=" + pointCount
                        + " distanceKm=" + finalDistanceKm + " elevationGainM=" + finalElevationGain
                        + " maxSpeedKmh=" + finalMaxSpeed + " avgSpeedKmh=" + finalAvg + " durationSec=" + durationSec);
            } else {
                BetaLogger.log("Track", "stopAndSave: no track id, durationSec=" + durationSec);
            }
        } catch (Exception e) {
            BetaLogger.log("SQLite", "stopAndSave recompute failed: " + e);
            durationSec = fallbackDurationSec;
        } finally {
            if (pointCur != null) try { pointCur.close(); } catch (Exception ignored) {}
            if (trackCur != null) try { trackCur.close(); } catch (Exception ignored) {}
            // db stays open for the service lifetime.
        }
        try { if (locationManager != null) locationManager.removeUpdates(locationListener); } catch (Exception ignored) {}
        recording = false;
        paused = false;
        currentSpeedKmh = 0;
        handler.removeCallbacks(tickRunnable);
        persistState(true, currentTrackId, durationSec);
        BetaLogger.log("Track", "stop saved trackId=" + currentTrackId + " durationSec=" + durationSec);
        BetaLogger.logMemory("TrackService");
    }

    private long parseIsoMs(String value) {
        if (value == null || value.trim().isEmpty()) return 0;
        try {
            return new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US).parse(value).getTime();
        } catch (Exception e) {
            return 0;
        }
    }

    private void discardTrack() {
        long trackId = currentTrackId;
        try { if (locationManager != null) locationManager.removeUpdates(locationListener); } catch (Exception ignored) {}
        recording = false;
        paused = false;
        currentSpeedKmh = 0;
        handler.removeCallbacks(tickRunnable);
        try {
            SQLiteDatabase db = database();
            db.beginTransaction();
            try {
                if (trackId > 0) {
                    db.delete("track_points", "track_id=?", new String[]{String.valueOf(trackId)});
                    db.delete("tracks", "id=?", new String[]{String.valueOf(trackId)});
                }
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
        } catch (Exception e) {
            BetaLogger.log("SQLite", "discardTrack failed: " + e);
        }
        BetaLogger.log("Track", "discard trackId=" + trackId);
        currentTrackId = -1;
        startedMs = 0; pausedAccumMs = 0; pausedMs = 0;
        distanceM = 0; elevationGainM = 0; maxSpeedKmh = 0; speedSum = 0; speedCount = 0;
        lastLat = null; lastLon = null; lastEle = null;
        persistState(true, -1, 0);
    }

    private void appendLocation(Location loc) {
        double lat = loc.getLatitude();
        double lon = loc.getLongitude();
        double ele = loc.hasAltitude() ? loc.getAltitude() : 0;
        double speedKmh = loc.hasSpeed() ? loc.getSpeed() * 3.6 : 0;
        currentSpeedKmh = speedKmh;

        if (lastLat != null && lastLon != null) {
            float[] res = new float[1];
            try { android.location.Location.distanceBetween(lastLat, lastLon, lat, lon, res); } catch (Exception ignored) {}
            float segM = res[0];
            // filter gross coordinate jumps: > 500 m between 3 s samples (likely GPS spike)
            if (segM <= 500f) {
                distanceM += segM;
                if (lastEle != null && ele > lastEle) elevationGainM += (ele - lastEle);
            }
        }
        lastLat = lat; lastLon = lon; lastEle = ele;
        maxSpeedKmh = Math.max(maxSpeedKmh, speedKmh);
        speedSum += speedKmh; speedCount++;

        try {
            SQLiteDatabase db = database();
            ContentValues v = new ContentValues();
            v.put("track_id", currentTrackId);
            v.put("lat", lat);
            v.put("lon", lon);
            v.put("ele", ele);
            v.put("speed", speedKmh);
            v.put("timestamp", nowIso());
            db.insert("track_points", null, v);
            // Live summary so a sudden shutdown does not lose stats
            ContentValues u = new ContentValues();
            u.put("distance_km", Math.round((distanceM / 1000.0) * 100.0) / 100.0);
            u.put("elevation_gain_m", Math.round(elevationGainM));
            u.put("max_speed_kmh", Math.round(maxSpeedKmh * 10.0) / 10.0);
            db.update("tracks", u, "id=?", new String[]{String.valueOf(currentTrackId)});
        } catch (Exception e) {
            BetaLogger.log("SQLite", "appendLocation failed: " + e);
        }
        persistState();
    }

    private long elapsedSec() {
        if (startedMs <= 0) return 0;
        long now = System.currentTimeMillis();
        long pausedExtra = (recording && paused && pausedMs > 0) ? (now - pausedMs) : 0;
        return Math.max(0, (now - startedMs - pausedAccumMs - pausedExtra) / 1000L);
    }

    private static String formatDuration(long sec) {
        long h = sec / 3600;
        long m = (sec % 3600) / 60;
        long s = sec % 60;
        return String.format(Locale.US, "%02d:%02d:%02d", h, m, s);
    }

    private void setServiceError(String msg) {
        String text = msg == null ? "" : msg;
        if (!text.trim().isEmpty()) BetaLogger.log("Service", "error: " + text);
        try {
            getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                    .putString("serviceError", text).apply();
        } catch (Exception e) {
            BetaLogger.log("Service", "save error failed: " + e);
        }
    }

    private void clearServiceError() { setServiceError(""); }

    private void persistState() { persistState(false, currentTrackId, 0); }

    private void persistState(boolean finished, long trackId, long durationSec) {
        try {
            android.content.SharedPreferences sp = getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            android.content.SharedPreferences.Editor e = sp.edit();
            e.putBoolean("recording", recording);
            e.putBoolean("paused", paused);
            e.putLong("trackId", trackId);
            e.putFloat("distanceKm", (float)(distanceM / 1000.0));
            long elapsed = elapsedSec();
            e.putLong("durationSec", finished ? durationSec : Math.max(0, elapsed));
            e.putFloat("speedKmh", (float) maxSpeedKmh);
            e.putFloat("currentSpeedKmh", (float) currentSpeedKmh);
            e.putFloat("avgSpeedKmh", (float) (speedCount > 0 ? speedSum / speedCount : 0));
            e.putFloat("elevationGainM", (float) elevationGainM);
            e.putString("lastLat", lastLat == null ? "" : String.valueOf(lastLat));
            e.putString("lastLon", lastLon == null ? "" : String.valueOf(lastLon));
            e.putString("startedAt", startedMs > 0 ? new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US).format(new Date(startedMs)) : "");
            e.putLong("startedMs", startedMs);
            e.putLong("pausedAccumMs", pausedAccumMs);
            e.putLong("pausedMs", pausedMs);
            e.putLong("nowMs", System.currentTimeMillis());
            e.apply();
        } catch (Exception ignored) {}
    }

    private String nowIso() {
        return new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US).format(new Date());
    }

    /** Adopts an unfinished SQLite track into the service state after an app restart. */
    public static void adoptActiveTrack(Context context, long trackId, long startedMs,
                                        double distanceKm, double elevationGainM, double maxSpeedKmh) {
        if (context == null || trackId <= 0) return;
        try {
            android.content.SharedPreferences sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            sp.edit()
                    .putBoolean("recording", true)
                    .putBoolean("paused", false)
                    .putLong("trackId", trackId)
                    .putLong("startedMs", startedMs > 0 ? startedMs : System.currentTimeMillis())
                    .putLong("pausedAccumMs", 0)
                    .putLong("pausedMs", 0)
                    .putLong("durationSec", 0)
                    .putFloat("distanceKm", (float) Math.max(0, distanceKm))
                    .putFloat("elevationGainM", (float) Math.max(0, elevationGainM))
                    .putFloat("speedKmh", (float) Math.max(0, maxSpeedKmh))
                    .putFloat("currentSpeedKmh", 0)
                    .putString("serviceError", "")
                    .apply();
            pendingAdoptActiveTrack = true;
            BetaLogger.log("TrackService", "adopted active trackId=" + trackId + " from SQLite");
        } catch (Exception e) {
            BetaLogger.log("SQLite", "adoptActiveTrack failed: " + e);
        }
    }

    public static String getStateJson(Context context) {
        try {
            android.content.SharedPreferences sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            org.json.JSONObject o = new org.json.JSONObject();
            o.put("recording", sp.getBoolean("recording", false));
            o.put("paused", sp.getBoolean("paused", false));
            o.put("trackId", sp.getLong("trackId", -1));
            o.put("distanceKm", Math.round(sp.getFloat("distanceKm", 0) * 100.0) / 100.0);
            o.put("durationSec", sp.getLong("durationSec", 0));
            o.put("speedKmh", Math.round(sp.getFloat("speedKmh", 0) * 10.0) / 10.0);
            o.put("currentSpeedKmh", Math.round(sp.getFloat("currentSpeedKmh", 0) * 10.0) / 10.0);
            o.put("avgSpeedKmh", Math.round(sp.getFloat("avgSpeedKmh", 0) * 10.0) / 10.0);
            o.put("elevationGainM", Math.round(sp.getFloat("elevationGainM", 0)));
            o.put("lastLat", sp.getString("lastLat", ""));
            o.put("lastLon", sp.getString("lastLon", ""));
            o.put("startedAt", sp.getString("startedAt", ""));
            o.put("serviceError", sp.getString("serviceError", ""));
            o.put("startedMs", sp.getLong("startedMs", 0));
            o.put("pausedAccumMs", sp.getLong("pausedAccumMs", 0));
            o.put("pausedMs", sp.getLong("pausedMs", 0));
            o.put("nowMs", System.currentTimeMillis());
            return o.toString();
        } catch (Exception e) {
            return "{\"recording\":false,\"paused\":false,\"trackId\":-1,\"distanceKm\":0,\"durationSec\":0,\"speedKmh\":0,\"currentSpeedKmh\":0,\"elevationGainM\":0,\"lastLat\":\"\",\"lastLon\":\"\",\"serviceError\":\"\"}";
        }
    }
}
