# EnduroLog — PROJECT CONTEXT (v0.9.0-beta)

Этот архив содержит полный набор исходников для продолжения разработки на ПК (Windows 11).
Собрано из рабочей директории `/root/endurolog_apk` (Android) и `~/esp_endurolog` (ESP32).

## 1) Приложение (Android)

- Пакет: `ru.endurolog.app`
- Текущая версия: `v0.9.0-beta`
- `versionCode`: `58` (см. `AndroidManifest.xml`, `android:versionCode="58"`, `android:versionName="0.9.0-beta"`)
- `minSdkVersion`: `29` (Android 10)
- `targetSdkVersion`: `34`
- UI: WebView + локальные ассеты (`assets/index.html`, `assets/style.css`, `assets/app.js`)
- Карта: MapLibre (`assets/maplibre-gl.js`, `assets/maplibre-gl.css`) + слои OpenTopo/OSM/ESRI/Яндекс
- Темы: `tactical`, `enduro-orange`, `field-day`
- Локальный мост JS↔Java: `@JavascriptInterface` в `src/ru/endurolog/app/AndroidBridge.java`

### Основные исходники
- `src/ru/endurolog/app/MainActivity.java` — Activity, WebView, edge-to-edge статус-бар (белые иконки), BLE-сканирование, разрешения, импорт/экспорт файлов.
- `src/ru/endurolog/app/AndroidBridge.java` — JS API (БД CRUD, экспорт/импорт JSON/ZIP, треки, офлайн-тайлы, BLE-привязка/чтение, share/backup).
- `src/ru/endurolog/app/DBHelper.java` — SQLite схема и миграции (v1..v5).
- `src/ru/endurolog/app/TrackRecordingService.java` — foreground-сервис записи трека (GPS).
- `src/ru/endurolog/app/BetaLogger.java` — лог/краш-лог.
- `src/ru/endurolog/app/ReminderScheduler.java`, `ReminderReceiver.java` — напоминания ТО.
- `assets/` — UI, стили, логика, MapLibre, фоновые изображения (`endurolog_header.jpg`, `endurolog_mountain_background.jpg`, `header_bg.jpg`).
- `res/` — иконки mipmap, layout, strings/colors/styles/xml.

## 2) Ключ подписи (обязательно тот же)

Файл ключа положен в архив: `keystore/endurolog.keystore`.

- Keystore: `keystore/endurolog.keystore`
- Alias: `endurolog`
- Store password: `endurolog123`
- Key password: `endurolog123`
- SHA-256 сертификата (текущий): `9c83c871e2e5a5a238489da3ccc7adef653b25b92b3ad56c88052607d1f14025`

Подписывать тем же ключом, иначе обновление поверх установленной версии потеряет данные/не установится.

Рекомендуемая подпись (как в проекте):
1. `zipalign -p -f 4 app-unsigned.apk app-aligned.apk`
2. `apksigner sign --ks keystore/endurolog.keystore --ks-key-alias endurolog --ks-pass pass:endurolog123 --key-pass pass:endurolog123 --out EnduroLog_vX.Y.Z-beta.apk app-aligned.apk`
3. `apksigner verify --print-certs EnduroLog_vX.Y.Z-beta.apk`

`apksigner` по умолчанию использует схемы v1/v2/v3 (для minSdk 29 этого достаточно). При сборке сохранять `applicationId`/`package` = `ru.endurolog.app`.

## 3) База данных SQLite

Файл БД в приложении: `endurolog.db` (`DBHelper.DB_NAME`), версия схемы: `DB_VERSION = 5`.

### Таблицы

#### `motorcycles`
- `id INTEGER PRIMARY KEY AUTOINCREMENT`
- `model TEXT NOT NULL`
- `year INTEGER`
- `displacement INTEGER`
- `vin TEXT`
- `photo_path TEXT`
- `hours REAL DEFAULT 0`
- `km REAL DEFAULT 0`
- `ble_sensor_mac TEXT`
- `ble_last_sync TEXT`
- `ble_battery INTEGER`
- `created_at TEXT DEFAULT CURRENT_TIMESTAMP`

#### `maintenance_records`
- `id INTEGER PRIMARY KEY AUTOINCREMENT`
- `motorcycle_id INTEGER NOT NULL` (FK -> `motorcycles.id` ON DELETE CASCADE)
- `category TEXT NOT NULL` (Двигатель/Подвеска/Трансмиссия/Тормоза/Электрика/Прочее)
- `title TEXT NOT NULL`
- `date TEXT`
- `hours REAL`
- `km REAL`
- `cost REAL DEFAULT 0`
- `notes TEXT`
- `photo_path TEXT`
- `next_hours_interval REAL`
- `next_days_interval INTEGER`
- `reminder_enabled INTEGER DEFAULT 0`
- `created_at TEXT DEFAULT CURRENT_TIMESTAMP`

#### `setups` (1 строка на мотоцикл, `motorcycle_id UNIQUE`)
- `id INTEGER PRIMARY KEY AUTOINCREMENT`
- `motorcycle_id INTEGER NOT NULL UNIQUE` (FK -> `motorcycles.id` ON DELETE CASCADE)
- Давления/клики: `front_pressure REAL`, `rear_pressure REAL`, `fork_compression INTEGER`, `fork_rebound INTEGER`, `shock_compression INTEGER`, `shock_rebound INTEGER`
- Трансмиссия/жиклёр: `front_sprocket INTEGER`, `rear_sprocket INTEGER`, `jetting TEXT`
- Общее: `notes TEXT`, `selected_season TEXT DEFAULT 'summer'`
- Заметки: `tires_note TEXT`, `fork_note TEXT`, `shock_note TEXT`, `transmission_note TEXT`
- Сезонные поля (summer/spring/winter): `*_main_jet`, `*_pilot_jet`, `*_needle`, `*_screw_map`, `*_note`
- `updated_at TEXT DEFAULT CURRENT_TIMESTAMP`

#### `consumables`
- `id INTEGER PRIMARY KEY AUTOINCREMENT`
- `motorcycle_id INTEGER` (FK -> `motorcycles.id` ON DELETE CASCADE)
- `name TEXT NOT NULL`
- `part_number TEXT`
- `quantity INTEGER DEFAULT 0`
- `notes TEXT`
- `created_at TEXT DEFAULT CURRENT_TIMESTAMP`

#### `tracks`
- `id INTEGER PRIMARY KEY AUTOINCREMENT`
- `motorcycle_id INTEGER`
- `name TEXT`
- `started_at TEXT`
- `finished_at TEXT`
- `distance_km REAL DEFAULT 0`
- `duration_sec INTEGER DEFAULT 0`
- `max_speed_kmh REAL DEFAULT 0`
- `avg_speed_kmh REAL DEFAULT 0`
- `elevation_gain_m REAL DEFAULT 0`
- `is_imported INTEGER DEFAULT 0`

#### `track_points`
- `id INTEGER PRIMARY KEY AUTOINCREMENT`
- `track_id INTEGER NOT NULL`
- `lat REAL NOT NULL`
- `lon REAL NOT NULL`
- `ele REAL`
- `speed REAL`
- `timestamp TEXT`

#### `offline_regions`
- `id INTEGER PRIMARY KEY AUTOINCREMENT`
- `name TEXT NOT NULL`
- `layer_id TEXT NOT NULL`
- `min_lat REAL NOT NULL`, `min_lon REAL NOT NULL`, `max_lat REAL NOT NULL`, `max_lon REAL NOT NULL`
- `min_zoom INTEGER NOT NULL`, `max_zoom INTEGER NOT NULL`
- `zoom_range TEXT`
- `tiles_count INTEGER DEFAULT 0`
- `size_bytes INTEGER DEFAULT 0`
- `size_mb REAL DEFAULT 0`
- `created_at TEXT DEFAULT CURRENT_TIMESTAMP`

## 4) Формат экспорта JSON (v1.2)

`AndroidBridge.exportJson()` формирует JSON:

```json
{
  "format_version": "1.2",
  "app_version": "0.9.0-beta",
  "exported_at": "YYYY-MM-DDTHH:MM:SSZ",
  "data": {
    "motorcycles": [ ... ],
    "maintenance_records": [ ... ],
    "setups": [ ... ],
    "consumables": [ ... ],
    "tracks": [ ... ],
    "track_points": [ ... ]
  }
}
```

ZIP-бэкап (`exportZip()`) содержит:
- `db/endurolog.db` (с WAL checkpoint перед упаковкой)
- `photos/*` (фото из filesDir)
- `backup_meta.json` с `format_version: "1.2"`, `app_version`, `exported_at`

Импорт поддерживает JSON и ZIP (см. `importJsonFile`/`importZipBackup` в `AndroidBridge.java`).

## 5) BLE-датчик моточасов (EnduroLog-HM)

Устройство: ESP32-C3 + SSD1306 128x64, BLE advertising, имя `EnduroLog-HM`.
Прошивка: `esp32_firmware/endurolog_ble_meter.ino`.

### 12-байтный manufacturer payload (companyId 0xFFFF)

Прошивка формирует `mfgData[12]`:
- `[0] = 0xFF`, `[1] = 0xFF` — companyId (LE 0xFFFF)
- `[2] = 0x45 ('E')`, `[3] = 0x4C ('L')` — сигнатура
- `[4..7] = totalSeconds` — uint32 little-endian (общее наработанное время, секунды)
- `[8..9] = currentRpm` — uint16 little-endian
- `[10] = batteryPercent` — uint8 (0..100)
- `[11] = status` — uint8 (1 = двигатель работает, 0 = остановлен)

Android читает через `ScanRecord.getManufacturerSpecificData(0xFFFF)`, поэтому в коде `MainActivity.parse/handleScanResult` видит 10 байт без companyId:
- `data[0]=0x45`, `data[1]=0x4C`
- `data[2..5]` = `totalSeconds` (LE uint32)
- `data[6..7]` = `currentRpm` (LE uint16)
- `data[8]` = `batteryPercent`
- `data[9]` = `engineStatus`

Привязка по MAC-адресу датчика; синхронизация моточасов: `hours = round(totalSeconds/3600 * 10) / 10`.

## 6) Сборка (ориентир)

В архиве нет папки `sdk` и артефактов сборки. Для локальной сборки на ПК нужны Android SDK/platform-tools/build-tools и platform android-34.
Типовой поток (как использовался в этом проекте): `aapt2 compile/link` -> `javac` -> `d8` -> упаковка APK -> `zipalign -p -f 4` -> `apksigner sign` тем же keystore.

Важно:
- не менять `package`/`applicationId`;
- увеличивать `versionCode` на каждый релиз;
- при сборке релиза подписывать только `keystore/endurolog.keystore`.
