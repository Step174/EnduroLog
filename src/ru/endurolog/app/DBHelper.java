package ru.endurolog.app;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;

public class DBHelper extends SQLiteOpenHelper {
    public static final String DB_NAME = "endurolog.db";
    public static final int DB_VERSION = 8;

    public DBHelper(Context context) {
        super(context, DB_NAME, null, DB_VERSION);
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE motorcycles (" +
                "id INTEGER PRIMARY KEY AUTOINCREMENT," +
                "model TEXT NOT NULL," +
                "year INTEGER," +
                "displacement INTEGER," +
                "vin TEXT," +
                "photo_path TEXT," +
                "hours REAL DEFAULT 0," +
                "km REAL DEFAULT 0," +
                "ble_sensor_mac TEXT," +
                "ble_last_sync TEXT," +
                "ble_battery INTEGER," +
                "engine_type TEXT DEFAULT '4T'," +
                "created_at TEXT DEFAULT CURRENT_TIMESTAMP" +
                ")");

        db.execSQL("CREATE TABLE maintenance_records (" +
                "id INTEGER PRIMARY KEY AUTOINCREMENT," +
                "motorcycle_id INTEGER NOT NULL," +
                "category TEXT NOT NULL," +
                "title TEXT NOT NULL," +
                "date TEXT," +
                "hours REAL," +
                "km REAL," +
                "cost REAL DEFAULT 0," +
                "notes TEXT," +
                "photo_path TEXT," +
                "next_hours_interval REAL," +
                "next_days_interval INTEGER," +
                "reminder_enabled INTEGER DEFAULT 0," +
                "created_at TEXT DEFAULT CURRENT_TIMESTAMP," +
                "FOREIGN KEY(motorcycle_id) REFERENCES motorcycles(id) ON DELETE CASCADE" +
                ")");

        db.execSQL(createSetupsTableSql());

        db.execSQL("CREATE TABLE consumables (" +
                "id INTEGER PRIMARY KEY AUTOINCREMENT," +
                "motorcycle_id INTEGER," +
                "name TEXT NOT NULL," +
                "part_number TEXT," +
                "quantity INTEGER DEFAULT 0," +
                "notes TEXT," +
                "created_at TEXT DEFAULT CURRENT_TIMESTAMP," +
                "FOREIGN KEY(motorcycle_id) REFERENCES motorcycles(id) ON DELETE CASCADE" +
                ")");

        db.execSQL(createTracksTableSql());
        db.execSQL(createTrackPointsTableSql());
        db.execSQL(createOfflineRegionsTableSql());
        db.execSQL(createServiceIntervalsTableSql());
        db.execSQL(createWaypointsTableSql());
    }

    private String createWaypointsTableSql() {
        return "CREATE TABLE waypoints (" +
                "id INTEGER PRIMARY KEY AUTOINCREMENT," +
                "name TEXT," +
                "lat REAL," +
                "lon REAL," +
                "icon TEXT DEFAULT 'pin'," +
                "is_visible INTEGER DEFAULT 1," +
                "created_at TEXT DEFAULT CURRENT_TIMESTAMP" +
                ")";
    }

    private String createServiceIntervalsTableSql() {
        return "CREATE TABLE service_intervals (" +
                "id INTEGER PRIMARY KEY AUTOINCREMENT," +
                "motorcycle_id INTEGER," +
                "category TEXT," +
                "title TEXT," +
                "interval_hours REAL," +
                "last_service_hours REAL," +
                "is_enabled INTEGER DEFAULT 1," +
                "notified_stage TEXT DEFAULT 'none'," +
                "FOREIGN KEY(motorcycle_id) REFERENCES motorcycles(id) ON DELETE CASCADE" +
                ")";
    }

    private String createTracksTableSql() {
        return "CREATE TABLE tracks (" +
                "id INTEGER PRIMARY KEY AUTOINCREMENT," +
                "motorcycle_id INTEGER," +
                "name TEXT," +
                "started_at TEXT," +
                "finished_at TEXT," +
                "distance_km REAL DEFAULT 0," +
                "duration_sec INTEGER DEFAULT 0," +
                "max_speed_kmh REAL DEFAULT 0," +
                "avg_speed_kmh REAL DEFAULT 0," +
                "elevation_gain_m REAL DEFAULT 0," +
                "is_imported INTEGER DEFAULT 0" +
                ")";
    }

    private String createTrackPointsTableSql() {
        return "CREATE TABLE track_points (" +
                "id INTEGER PRIMARY KEY AUTOINCREMENT," +
                "track_id INTEGER NOT NULL," +
                "lat REAL NOT NULL," +
                "lon REAL NOT NULL," +
                "ele REAL," +
                "speed REAL," +
                "timestamp TEXT" +
                ")";
    }

    private String createOfflineRegionsTableSql() {
        return "CREATE TABLE offline_regions (" +
                "id INTEGER PRIMARY KEY AUTOINCREMENT," +
                "name TEXT NOT NULL," +
                "layer_id TEXT NOT NULL," +
                "min_lat REAL NOT NULL," +
                "min_lon REAL NOT NULL," +
                "max_lat REAL NOT NULL," +
                "max_lon REAL NOT NULL," +
                "min_zoom INTEGER NOT NULL," +
                "max_zoom INTEGER NOT NULL," +
                "zoom_range TEXT," +
                "tiles_count INTEGER DEFAULT 0," +
                "size_bytes INTEGER DEFAULT 0," +
                "size_mb REAL DEFAULT 0," +
                "created_at TEXT DEFAULT CURRENT_TIMESTAMP" +
                ")";
    }

    private String createSetupsTableSql() {
        return "CREATE TABLE setups (" +
                "id INTEGER PRIMARY KEY AUTOINCREMENT," +
                "motorcycle_id INTEGER NOT NULL UNIQUE," +
                "front_pressure REAL," +
                "rear_pressure REAL," +
                "fork_compression INTEGER," +
                "fork_rebound INTEGER," +
                "shock_compression INTEGER," +
                "shock_rebound INTEGER," +
                "front_sprocket INTEGER," +
                "rear_sprocket INTEGER," +
                "jetting TEXT," +
                "notes TEXT," +
                "selected_season TEXT DEFAULT 'summer'," +
                "oil_ratio TEXT DEFAULT '1:40'," +
                "tires_note TEXT," +
                "fork_note TEXT," +
                "shock_note TEXT," +
                "transmission_note TEXT," +
                "summer_main_jet TEXT," +
                "summer_pilot_jet TEXT," +
                "summer_needle TEXT," +
                "summer_screw_map TEXT," +
                "summer_note TEXT," +
                "spring_main_jet TEXT," +
                "spring_pilot_jet TEXT," +
                "spring_needle TEXT," +
                "spring_screw_map TEXT," +
                "spring_note TEXT," +
                "winter_main_jet TEXT," +
                "winter_pilot_jet TEXT," +
                "winter_needle TEXT," +
                "winter_screw_map TEXT," +
                "winter_note TEXT," +
                "updated_at TEXT DEFAULT CURRENT_TIMESTAMP," +
                "FOREIGN KEY(motorcycle_id) REFERENCES motorcycles(id) ON DELETE CASCADE" +
                ")";
    }

    @Override
    public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        BetaLogger.log("SQLite", "upgrade " + oldVersion + " -> " + newVersion);
        if (oldVersion < 2) {
            migrateToV2(db);
        }
        if (oldVersion < 3) {
            migrateToV3(db);
        }
        if (oldVersion < 4) {
            migrateToV4(db);
        }
        if (oldVersion < 5) {
            migrateToV5(db);
        }
        if (oldVersion < 6) {
            migrateToV6(db);
        }
        if (oldVersion < 7) {
            migrateToV7(db);
        }
        if (oldVersion < 8) {
            migrateToV8(db);
        }
    }

    private void migrateToV8(SQLiteDatabase db) {
        // Регламентное ТО: поле состояния напоминаний + аккуратная инициализация базы отсчёта.
        addColumnIfMissing(db, "service_intervals", "notified_stage", "TEXT DEFAULT 'none'");
        // notified_stage для существующих строк без значения -> 'none'.
        try { db.execSQL("UPDATE service_intervals SET notified_stage = 'none' WHERE notified_stage IS NULL OR notified_stage = ''"); } catch (Exception ignored) {}
        // last_service_hours = 0/NULL и нет истории ТО этой категории -> берём текущие моточасы мотоцикла
        // (иначе — часы последней выполненной работы той же категории). Данные пользователя не удаляем.
        try {
            db.execSQL(
                "UPDATE service_intervals SET last_service_hours = COALESCE(" +
                "  (SELECT MAX(m.hours) FROM maintenance_records m " +
                "     WHERE m.motorcycle_id = service_intervals.motorcycle_id " +
                "       AND m.category = service_intervals.category AND m.hours IS NOT NULL), " +
                "  (SELECT mo.hours FROM motorcycles mo WHERE mo.id = service_intervals.motorcycle_id), 0) " +
                "WHERE last_service_hours IS NULL OR last_service_hours = 0");
        } catch (Exception ignored) {}
    }

    private void migrateToV7(SQLiteDatabase db) {
        // Путевые метки. Безопасно: создаёт таблицу, если её нет, не трогая остальные данные.
        db.execSQL("CREATE TABLE IF NOT EXISTS waypoints (" +
                "id INTEGER PRIMARY KEY AUTOINCREMENT," +
                "name TEXT," +
                "lat REAL," +
                "lon REAL," +
                "icon TEXT DEFAULT 'pin'," +
                "is_visible INTEGER DEFAULT 1," +
                "created_at TEXT DEFAULT CURRENT_TIMESTAMP" +
                ")");
    }

    private void migrateToV6(SQLiteDatabase db) {
        // Add engine_type to motorcycles (existing rows default to '4T'), oil_ratio to setups, and the new intervals table.
        addColumnIfMissing(db, "motorcycles", "engine_type", "TEXT DEFAULT '4T'");
        addColumnIfMissing(db, "setups", "oil_ratio", "TEXT DEFAULT '1:40'");
        db.execSQL("CREATE TABLE IF NOT EXISTS service_intervals (" +
                "id INTEGER PRIMARY KEY AUTOINCREMENT," +
                "motorcycle_id INTEGER," +
                "category TEXT," +
                "title TEXT," +
                "interval_hours REAL," +
                "last_service_hours REAL," +
                "is_enabled INTEGER DEFAULT 1," +
                "FOREIGN KEY(motorcycle_id) REFERENCES motorcycles(id) ON DELETE CASCADE" +
                ")");
        try { db.execSQL("UPDATE motorcycles SET engine_type = '4T' WHERE engine_type IS NULL OR engine_type = ''"); } catch (Exception ignored) {}
    }

    private void migrateToV4(SQLiteDatabase db) {
        // Safe: keeps all existing data; creates track tables if missing.
        db.execSQL("CREATE TABLE IF NOT EXISTS tracks (" +
                "id INTEGER PRIMARY KEY AUTOINCREMENT," +
                "motorcycle_id INTEGER," +
                "name TEXT," +
                "started_at TEXT," +
                "finished_at TEXT," +
                "distance_km REAL DEFAULT 0," +
                "duration_sec INTEGER DEFAULT 0," +
                "max_speed_kmh REAL DEFAULT 0," +
                "avg_speed_kmh REAL DEFAULT 0," +
                "elevation_gain_m REAL DEFAULT 0," +
                "is_imported INTEGER DEFAULT 0" +
                ")");
        db.execSQL("CREATE TABLE IF NOT EXISTS track_points (" +
                "id INTEGER PRIMARY KEY AUTOINCREMENT," +
                "track_id INTEGER NOT NULL," +
                "lat REAL NOT NULL," +
                "lon REAL NOT NULL," +
                "ele REAL," +
                "speed REAL," +
                "timestamp TEXT" +
                ")");
    }

    private void migrateToV5(SQLiteDatabase db) {
        db.execSQL(createOfflineRegionsTableSql());
    }

    private void migrateToV3(SQLiteDatabase db) {
        addColumnIfMissing(db, "motorcycles", "ble_sensor_mac", "TEXT");
        addColumnIfMissing(db, "motorcycles", "ble_last_sync", "TEXT");
        addColumnIfMissing(db, "motorcycles", "ble_battery", "INTEGER");
    }

    private void migrateToV2(SQLiteDatabase db) {
        // Add new columns safely. Keep existing data.
        addColumnIfMissing(db, "setups", "selected_season", "TEXT DEFAULT 'summer'");
        addColumnIfMissing(db, "setups", "tires_note", "TEXT");
        addColumnIfMissing(db, "setups", "fork_note", "TEXT");
        addColumnIfMissing(db, "setups", "shock_note", "TEXT");
        addColumnIfMissing(db, "setups", "transmission_note", "TEXT");
        addColumnIfMissing(db, "setups", "summer_main_jet", "TEXT");
        addColumnIfMissing(db, "setups", "summer_pilot_jet", "TEXT");
        addColumnIfMissing(db, "setups", "summer_needle", "TEXT");
        addColumnIfMissing(db, "setups", "summer_screw_map", "TEXT");
        addColumnIfMissing(db, "setups", "summer_note", "TEXT");
        addColumnIfMissing(db, "setups", "spring_main_jet", "TEXT");
        addColumnIfMissing(db, "setups", "spring_pilot_jet", "TEXT");
        addColumnIfMissing(db, "setups", "spring_needle", "TEXT");
        addColumnIfMissing(db, "setups", "spring_screw_map", "TEXT");
        addColumnIfMissing(db, "setups", "spring_note", "TEXT");
        addColumnIfMissing(db, "setups", "winter_main_jet", "TEXT");
        addColumnIfMissing(db, "setups", "winter_pilot_jet", "TEXT");
        addColumnIfMissing(db, "setups", "winter_needle", "TEXT");
        addColumnIfMissing(db, "setups", "winter_screw_map", "TEXT");
        addColumnIfMissing(db, "setups", "winter_note", "TEXT");

        // Preserve legacy data: old 'jetting' -> summer_screw_map (if empty), old 'notes' -> summer_note (if empty)
        try {
            db.execSQL("UPDATE setups SET summer_screw_map = jetting WHERE (summer_screw_map IS NULL OR summer_screw_map = '') AND jetting IS NOT NULL AND jetting != ''");
            db.execSQL("UPDATE setups SET summer_note = notes WHERE (summer_note IS NULL OR summer_note = '') AND notes IS NOT NULL AND notes != ''");
        } catch (Exception ignored) {}
    }

    private void addColumnIfMissing(SQLiteDatabase db, String table, String column, String type) {
        if (hasColumn(db, table, column)) return;
        try {
            db.execSQL("ALTER TABLE " + table + " ADD COLUMN " + column + " " + type);
        } catch (Exception e) {
            BetaLogger.log("SQLite", "addColumnIfMissing " + table + "." + column + ": " + e);
        }
    }

    private boolean hasColumn(SQLiteDatabase db, String table, String column) {
        Cursor c = null;
        try {
            c = db.rawQuery("PRAGMA table_info(" + table + ")", null);
            int nameIdx = c.getColumnIndex("name");
            while (c.moveToNext()) {
                if (column.equalsIgnoreCase(c.getString(nameIdx))) return true;
            }
            return false;
        } catch (Exception e) {
            BetaLogger.log("SQLite", "hasColumn " + table + "." + column + ": " + e);
            return false;
        } finally {
            if (c != null) c.close();
        }
    }

    @Override
    public void onOpen(SQLiteDatabase db) {
        super.onOpen(db);
        try { BetaLogger.log("SQLite", "opened endurolog.db version=" + db.getVersion()); } catch (Exception ignored) {}
    }

    @Override
    public void onConfigure(SQLiteDatabase db) {
        super.onConfigure(db);
        db.setForeignKeyConstraintsEnabled(true);
    }
}
