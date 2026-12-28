package ru.endurolog.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebViewClient;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

public class MainActivity extends Activity {
    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final int PERM_REQUEST = 2001;
    private static final int BLE_PERM_REQUEST = 3001;
    private static final int GPX_PICK_REQUEST = 4001;
    private static final int TRACK_PERM_REQUEST = 5001;
    private int gpxTargetMotorcycleId = -1;
    // Deferred actions that must wait until location permissions are granted.
    private String pendingTrackAction = ""; // "start" | "locate"
    private int pendingStartMotoId = 0;

    private volatile boolean isNavigatorModeActive = false;
    public void setNavigatorModeActive(boolean active) { this.isNavigatorModeActive = active; }
    public static MainActivity instance;
    private boolean pendingOpenNavigator = false;

    // BLE
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private BluetoothLeScanner bleScanner;
    private ScanCallback bleScanCallback;
    private boolean bleScanning = false;
    private String bleScanMode = ""; // "bind" | "sync"
    private int bleTargetMotoId = -1;
    private String bleTargetMac = null;
    private final Map<String, JSONObject> bleScanResults = Collections.synchronizedMap(new LinkedHashMap<String, JSONObject>());
    private String bleLastError = "";
    private long bleLastSyncEpoch = 0;
    private Runnable bleStopRunnable = null;
    private int pendingBleSeconds = 0;
    private String pendingBleMode = "";
    private int pendingBleMotoId = -1;
    private String pendingBleMac = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        instance = this;
        BetaLogger.installCrashHandler(this);
        BetaLogger.log("MainActivity", "onCreate");
        applyEdgeToEdge(true);
        webView = new WebView(this);
        configureWebView(webView);
        requestNeededPermissions();
        try { ReminderScheduler.rescheduleAll(this); } catch (Exception ignored) {}
    }

    // v0.8.7+: edge-to-edge with ALWAYS light (white) system status-bar icons.
    // The mountain header is dark in every theme, so light status-bar icons must never be enabled.
    public void applyEdgeToEdge(final boolean lightStatusBarIcons) {
        try {
            final Window window = getWindow();
            window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS);
            window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            window.setStatusBarColor(android.graphics.Color.TRANSPARENT);
            window.setNavigationBarColor(android.graphics.Color.TRANSPARENT);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                WindowManager.LayoutParams lp = window.getAttributes();
                lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                window.setAttributes(lp);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                window.setDecorFitsSystemWindows(false);
                android.view.WindowInsetsController c = window.getInsetsController();
                if (c != null) {
                    // Explicitly clear the light-appearance bits: white icons on the dark mountain header.
                    c.setSystemBarsAppearance(0, android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS);
                    c.setSystemBarsAppearance(0, android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
                }
            } else {
                int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
                // Never set View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR: it would draw black icons.
                window.getDecorView().setSystemUiVisibility(flags);
            }
        } catch (Exception ignored) {}
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        try {
            if (webView != null) {
                webView.post(new Runnable() {
                    @Override public void run() {
                        try {
                            webView.evaluateJavascript("if(window.state && state.trackMap) state.trackMap.resize();", null);
                        } catch (Exception ignored) {}
                    }
                });
            }
        } catch (Exception ignored) {}
    }

    public void applyThemeStatusBar(final String theme) {
        // v0.8.7: the header is always a dark mountain photo -> always white status-bar icons.
        runOnUiThread(new Runnable() {
            @Override public void run() { applyEdgeToEdge(true); }
        });
    }

    private void configureWebView(final WebView webView) {
        // v1.2.14: LOAD_DEFAULT вместо LOAD_NO_CACHE + без clearCache при каждом старте —
        // сохраняем кэш MapLibre-тайлов и статики, чтобы WebView не перекачивал всё заново.
        setContentView(webView);

        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setGeolocationEnabled(true);
        ws.setAllowFileAccess(true);
        ws.setAllowContentAccess(true);
        ws.setAllowFileAccessFromFileURLs(true);
        ws.setAllowUniversalAccessFromFileURLs(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setSupportZoom(false);
        ws.setBuiltInZoomControls(false);
        ws.setDisplayZoomControls(false);
        ws.setLoadWithOverviewMode(true);
        ws.setUseWideViewPort(true);
        ws.setCacheMode(WebSettings.LOAD_DEFAULT);
        try { ws.setUserAgentString("EnduroLog-Android/1.2.16-beta (ru.endurolog.app)"); } catch (Exception ignored) {}

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                try {
                    if (request == null || request.getUrl() == null) return super.shouldInterceptRequest(view, request);
                    Uri uri = request.getUrl();
                    WebResourceResponse cached = maybeServeOfflineTile(uri);
                    if (cached != null) return cached;
                } catch (Exception ignored) {}
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, android.webkit.WebResourceError error) {
                super.onReceivedError(view, request, error);
                try {
                    String url = request == null || request.getUrl() == null ? "" : request.getUrl().toString();
                    String msg = error == null ? "" : String.valueOf(error.getDescription());
                    BetaLogger.log("WebView", "onReceivedError url=" + url + " error=" + msg);
                } catch (Exception ignored) {}
            }

            @Override
            public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                try {
                    BetaLogger.log("WebView", "onRenderProcessGone crashed=" + (detail != null && detail.didCrash()));
                } catch (Exception ignored) {}
                if (view == null) return false;
                ViewGroup parent = (ViewGroup) view.getParent();
                if (parent != null) parent.removeView(view);
                try { view.destroy(); } catch (Exception ignored) {}
                // Recreate WebView; DO NOT stop TrackRecordingService.
                MainActivity.this.webView = new WebView(MainActivity.this);
                configureWebView(MainActivity.this.webView);
                BetaLogger.log("WebView", "recreated after renderer gone; recording service untouched");
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (AndroidBridge.pendingOpenNavigator) {
                    AndroidBridge.pendingOpenNavigator = false;
                    view.postDelayed(new Runnable() {
                        @Override public void run() {
                            try { view.evaluateJavascript("if(window.openNavigatorFromNotification) window.openNavigatorFromNotification();", null); } catch (Exception ignored) {}
                        }
                    }, 300);
                }
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, android.webkit.GeolocationPermissions.Callback callback) {
                try {
                    // Permissions are checked/requested natively before any location access.
                    // Granting the WebView prompt avoids "User denied Geolocation" JS errors.
                    callback.invoke(origin, true, false);
                } catch (Exception ignored) {}
            }

            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback, WebChromeClient.FileChooserParams fileChooserParams) {
                if (MainActivity.this.filePathCallback != null) {
                    MainActivity.this.filePathCallback.onReceiveValue(null);
                }
                MainActivity.this.filePathCallback = filePathCallback;
                Intent intent;
                try {
                    intent = fileChooserParams.createIntent();
                } catch (Exception e) {
                    intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                }
                try {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, false);
                    startActivityForResult(Intent.createChooser(intent, "Выберите файл"), FILE_CHOOSER_REQUEST);
                } catch (Exception e) {
                    MainActivity.this.filePathCallback = null;
                    Toast.makeText(MainActivity.this, "Не удалось открыть выбор файла", Toast.LENGTH_SHORT).show();
                    return false;
                }
                return true;
            }

            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("OK", (d, w) -> result.confirm())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("Да", (d, w) -> result.confirm())
                        .setNegativeButton("Нет", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, final JsPromptResult result) {
                final EditText input = new EditText(MainActivity.this);
                input.setText(defaultValue != null ? defaultValue : "");
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setView(input)
                        .setPositiveButton("OK", (d, w) -> result.confirm(input.getText().toString()))
                        .setNegativeButton("Отмена", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }
        });

        webView.addJavascriptInterface(new AndroidBridge(this, webView, new DBHelper(this)), "AndroidBridge");
        handleNavigatorIntent(getIntent());
        webView.loadUrl("file:///android_asset/index.html");
        BetaLogger.log("WebView", "loaded file:///android_asset/index.html");
    }

    @Override
    protected void onStart() {
        super.onStart();
        BetaLogger.log("MainActivity", "onStart");
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleNavigatorIntent(intent);
        if (pendingOpenNavigator && webView != null) {
            pendingOpenNavigator = false;
            webView.post(new Runnable() {
                @Override public void run() {
                    try { webView.evaluateJavascript("window.openNavigatorFromNotification && window.openNavigatorFromNotification();", null); } catch (Exception ignored) {}
                }
            });
        }
    }

    private void handleNavigatorIntent(Intent intent) {
        try {
            if (intent != null && intent.getBooleanExtra("open_navigator", false)) {
                pendingOpenNavigator = true;
            }
        } catch (Exception ignored) {}
    }

    public void pickGpx(int motorcycleId, Intent intent) {
        gpxTargetMotorcycleId = motorcycleId;
        try {
            startActivityForResult(Intent.createChooser(intent, "Выберите GPX-файл"), GPX_PICK_REQUEST);
        } catch (Exception e) {
            Toast.makeText(this, "Не удалось открыть выбор GPX", Toast.LENGTH_SHORT).show();
        }
    }

    public boolean hasLocationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    public boolean hasAllLocationPermissions() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                && checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    /**
     * Requests ONLY foreground location (+ POST_NOTIFICATIONS on 13+).
     * ACCESS_BACKGROUND_LOCATION must never be in this list: on Android 11+
     * a combined request is silently rejected by the system.
     */
    public void requestTrackingPermissions() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
        ArrayList<String> need = new ArrayList<String>();
        if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.ACCESS_FINE_LOCATION);
        if (checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.POST_NOTIFICATIONS);
        }
        if (!need.isEmpty()) {
            try { requestPermissions(need.toArray(new String[0]), TRACK_PERM_REQUEST); }
            catch (Exception e) { notifyTrackPermissionResult(false, "Не удалось запросить разрешения: " + e.getMessage()); }
        }
    }

    /** Remembers the deferred action, then asks for permissions (no service start yet). */
    public boolean requestStartTrack(int motorcycleId) {
        if (hasLocationPermission()) return true;
        pendingTrackAction = "start";
        pendingStartMotoId = motorcycleId;
        requestTrackingPermissions();
        return false;
    }

    /** Remembers that after permissions are granted we should push coordinates to the map. */
    public boolean requestLocateMe() {
        if (hasLocationPermission()) return true;
        pendingTrackAction = "locate";
        requestTrackingPermissions();
        return false;
    }

    public void startTrackService(int motorcycleId) {
        try {
            Intent i = new Intent(this, TrackRecordingService.class);
            i.setAction(TrackRecordingService.ACTION_START);
            i.putExtra(TrackRecordingService.EXTRA_MOTORCYCLE_ID, motorcycleId);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(i);
            else startService(i);
            notifyTrackStartResult(true, "");
        } catch (SecurityException e) {
            notifyTrackStartResult(false, "Нет разрешения на запуск записи GPS: " + e.getMessage());
        } catch (Exception e) {
            notifyTrackStartResult(false, "Не удалось запустить запись: " + e.getMessage());
        }
    }

    private void notifyTrackStartResult(boolean ok, String error) {
        final String err = error == null ? "" : error.replace("'", "\\'").replace("\n", " ");
        final String js = "(function(){try{window.onTrackStartPermissionResult && window.onTrackStartPermissionResult(" + ok + ",'" + err + "');}catch(e){}})()";
        runOnUiThread(() -> { try { webView.evaluateJavascript(js, null); } catch (Exception ignored) {} });
    }

    private void notifyTrackPermissionResult(boolean ok, String error) {
        final String err = error == null ? "" : error.replace("'", "\\'").replace("\n", " ");
        final String js = "(function(){try{window.onTrackPermissionError && window.onTrackPermissionError('" + err + "');}catch(e){}})()";
        runOnUiThread(() -> { try { webView.evaluateJavascript(js, null); } catch (Exception ignored) {} });
    }

    private void requestNeededPermissions() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            java.util.ArrayList<String> need = new java.util.ArrayList<String>();
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                need.add(Manifest.permission.POST_NOTIFICATIONS);
            }
            if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                need.add(Manifest.permission.CAMERA);
            }
            if (checkSelfPermission(Manifest.permission.READ_MEDIA_IMAGES) != PackageManager.PERMISSION_GRANTED) {
                need.add(Manifest.permission.READ_MEDIA_IMAGES);
            }
            if (!need.isEmpty()) requestPermissions(need.toArray(new String[0]), PERM_REQUEST);
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            java.util.ArrayList<String> need = new java.util.ArrayList<String>();
            if (checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
                need.add(Manifest.permission.READ_EXTERNAL_STORAGE);
            }
            if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                need.add(Manifest.permission.CAMERA);
            }
            if (!need.isEmpty()) requestPermissions(need.toArray(new String[0]), PERM_REQUEST);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (filePathCallback == null) return;
            Uri[] results = null;
            if (resultCode == Activity.RESULT_OK && data != null) {
                String dataString = data.getDataString();
                ClipData clipData = data.getClipData();
                if (clipData != null && clipData.getItemCount() > 0) {
                    results = new Uri[clipData.getItemCount()];
                    for (int i = 0; i < clipData.getItemCount(); i++) {
                        results[i] = clipData.getItemAt(i).getUri();
                    }
                } else if (dataString != null) {
                    results = new Uri[]{Uri.parse(dataString)};
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        } else if (requestCode == GPX_PICK_REQUEST) {
            if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) return;
            final Uri uri = data.getData();
            final int motoId = gpxTargetMotorcycleId;
            try {
                getContentResolver().takePersistableUriPermission(uri, data.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION));
            } catch (Exception ignored) {}
            try {
                // import via bridge running on main thread, then refresh WebView list
                AndroidBridge bridge = new AndroidBridge(this, webView, new DBHelper(this));
                final String res = bridge.importGpxUri(uri.toString(), motoId);
                webView.evaluateJavascript("(function(){try{window.onGpxImported && window.onGpxImported(" + JSONObject.quote(res) + ");}catch(e){}})()", null);
            } catch (Exception e) {
                webView.evaluateJavascript("(function(){try{window.onGpxImported && window.onGpxImported(" + JSONObject.quote("{\"ok\":false,\"error\":\"Ошибка.importer\"}") + ");}catch(e){}})()", null);
            }
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        BetaLogger.log("MainActivity", "onResume");
        BetaLogger.logMemory("MainActivity");
        // Автосинхронизация: только если активный мотоцикл имеет привязанный MAC.
        // Небольшая задержка, чтобы WebView/JS успели подняться.
        mainHandler.postDelayed(new Runnable() {
            @Override public void run() { maybeAutoSyncActiveMoto(); }
        }, 1200);
    }

    @Override
    protected void onPause() {
        super.onPause();
        BetaLogger.log("MainActivity", "onPause");
        // Экономия батареи: вне приложения сканирование не живёт.
        stopBleScan(false);
    }

    @Override
    protected void onStop() {
        super.onStop();
        BetaLogger.log("MainActivity", "onStop");
        BetaLogger.logMemory("MainActivity");
    }

    @Override
    protected void onDestroy() {
        BetaLogger.log("MainActivity", "onDestroy");
        try { BetaLogger.exportLogToDownloads("EnduroLog_log"); } catch (Exception ignored) {}
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (isNavigatorModeActive) {
            try {
                if (webView != null) {
                    webView.evaluateJavascript("(function(){try{if(window.exitNavigatorMode){window.exitNavigatorMode(); return 'ok';}}catch(e){} return 'no';})()", null);
                    return;
                }
            } catch (Exception ignored) {}
        }
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    /** Exposed for native location callbacks from AndroidBridge. */
    public WebView webViewForLocation() { return webView; }

    // ---------- Offline map tile cache ----------
    private File offlineTileFile(String layer, int z, int x, int y) {
        File dir = new File(getFilesDir(), "offline_tiles/" + layer + "/" + z + "/" + x);
        return new File(dir, y + ".png");
    }

    private String tileLayerForHost(String host, Uri uri) {
        if (host == null) return null;
        host = host.toLowerCase(Locale.US);
        if (host.endsWith("tile.opentopomap.org")) return "opentopo";
        if (host.endsWith("tile.openstreetmap.org")) return "osm";
        if (host.contains("tile-cyclosm.openstreetmap.fr")) return "cyclosm";
        // Yandex: distinguish scheme vs satellite
        if (host.contains("yandex.net") || host.contains("yandex.ru")) {
            try {
                String l = uri != null ? uri.getQueryParameter("l") : null;
                if ("sat".equalsIgnoreCase(l) || host.contains("core-sat")) return "yandex_sat";
                if ("map".equalsIgnoreCase(l) || host.contains("core-renderer-tiles")) return "yandex_map";
            } catch (Exception ignored) {}
            // fallback by host
            if (host.contains("sat")) return "yandex_sat";
            return "yandex_map";
        }
        // ESRI: World_Topo_Map vs World_Imagery (satellite)
        if (host.contains("arcgisonline.com")) {
            try {
                String path = uri != null ? uri.getPath() : null;
                if (path != null && path.toLowerCase(Locale.US).contains("world_topo_map")) return "esri_topo";
            } catch (Exception ignored) {}
            return "esri";
        }
        // Google satellite tiles (mt{0-3}.google.com/vt/lyrs=s&x=..&y=..&z=..) — only tile URLs carry the "lyrs" query param
        if (host.contains("google.com")) {
            try {
                String lyrs = uri != null ? uri.getQueryParameter("lyrs") : null;
                if (lyrs != null) return "google_sat";
            } catch (Exception ignored) {}
        }
        // OpenFreeMap (legacy) и VersaTiles векторные тайлы / глифы / спрайты / style.json — единый кэш по пути URL
        if (host.contains("openfreemap.org")) return "ofm";
        if (host.contains("versatiles.org")) return "vs";
        return null;
    }

    private String tileLayerForHost(String host) { return tileLayerForHost(host, null); }

    private final java.util.concurrent.ExecutorService tileCacheExec = java.util.concurrent.Executors.newFixedThreadPool(2);
    private final java.util.Set<String> tileCacheInflight = java.util.Collections.synchronizedSet(new java.util.HashSet<String>());

    private WebResourceResponse maybeServeOfflineTile(Uri uri) {
        try {
            if (uri == null) return null;
            String scheme = uri.getScheme();
            if (scheme == null) return null;
            if (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) return null;
            String host = uri.getHost();
            String layer = tileLayerForHost(host, uri);
            if (layer == null) return null;
            if ("ofm".equals(layer)) return maybeServePathCached(uri, "ofm");
            if ("vs".equals(layer)) return maybeServePathCached(uri, "vs");
            int z, x, y;
            if ("yandex_map".equals(layer) || "yandex_sat".equals(layer) || "google_sat".equals(layer)) {
                String zS = uri.getQueryParameter("z");
                String xS = uri.getQueryParameter("x");
                String yS = uri.getQueryParameter("y");
                if (zS == null || xS == null || yS == null) return null;
                z = Integer.parseInt(zS); x = Integer.parseInt(xS); y = Integer.parseInt(yS);
            } else {
                // Expected path: /{z}/{x}/{y}.png or /{z}/{y}/{x} (ESRI)
                List<String> segs = uri.getPathSegments();
                if (segs == null || segs.size() < 3) return null;
                int n = segs.size();
                if ("esri".equals(layer) || "esri_topo".equals(layer)) {
                    // https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery|World_Topo_Map/MapServer/tile/{z}/{y}/{x}
                    String zS = segs.get(n - 3);
                    String yS = segs.get(n - 2);
                    String xS = segs.get(n - 1);
                    if (xS.endsWith(".png")) xS = xS.substring(0, xS.length() - 4);
                    z = Integer.parseInt(zS); y = Integer.parseInt(yS); x = Integer.parseInt(xS);
                } else {
                    String zS = segs.get(n - 3);
                    String xS = segs.get(n - 2);
                    String yS = segs.get(n - 1);
                    if (yS.endsWith(".png")) yS = yS.substring(0, yS.length() - 4);
                    z = Integer.parseInt(zS); x = Integer.parseInt(xS); y = Integer.parseInt(yS);
                }
            }
            final File f = offlineTileFile(layer, z, x, y);
            if (f.exists() && f.length() > 0) {
                FileInputStream fis = new FileInputStream(f);
                java.util.HashMap<String, String> headers = new java.util.HashMap<String, String>();
                headers.put("Access-Control-Allow-Origin", "*");
                headers.put("Cache-Control", "max-age=86400");
                return new WebResourceResponse("image/png", null, 200, "OK", headers, fis);
            }

            // Not cached: let WebView fetch natively (fast, parallel). Cache in background.
            final String urlStr = uri.toString();
            final String key = layer + "/" + z + "/" + x + "/" + y;
            if (tileCacheInflight.add(key)) {
                tileCacheExec.execute(new Runnable() {
                    @Override public void run() {
                        try {
                            if (f.exists() && f.length() > 0) return;
                            java.net.URL url = new java.net.URL(urlStr);
                            java.net.HttpURLConnection conn = (java.net.HttpURLConnection) url.openConnection();
                            conn.setConnectTimeout(8000);
                            conn.setReadTimeout(10000);
                            conn.setRequestProperty("User-Agent", "EnduroLog-Android/1.2.16-beta (ru.endurolog.app)");
                            conn.setRequestProperty("Referer", "https://endurolog.ru");
                            conn.setRequestProperty("Accept", "image/png,image/*,*/*;q=0.8");
                            int code = conn.getResponseCode();
                            if (code != 200) { conn.disconnect(); return; }
                            InputStream in = conn.getInputStream();
                            byte[] data = readAllBytes(in);
                            in.close();
                            conn.disconnect();
                            if (data == null || data.length == 0) return;
                            File dir = f.getParentFile();
                            if (dir != null && !dir.exists()) dir.mkdirs();
                            FileOutputStream fos = new FileOutputStream(f);
                            fos.write(data);
                            fos.close();
                        } catch (Exception ignored) {
                        } finally {
                            tileCacheInflight.remove(key);
                        }
                    }
                });
            }
            return null; // let WebView load directly
        } catch (Exception ignored) {}
        return null;
    }

    // --- OpenFreeMap: кэш векторных .pbf тайлов, глифов, спрайтов и tilejson по пути URL ---
    private String resourceContentType(String rel) {
        String r = rel.toLowerCase(Locale.US);
        if (r.endsWith(".pbf")) return "application/x-protobuf";
        if (r.endsWith(".json")) return "application/json";
        if (r.endsWith(".png")) return "image/png";
        if (r.endsWith(".webp")) return "image/webp";
        if (r.endsWith(".jpg") || r.endsWith(".jpeg")) return "image/jpeg";
        if (r.endsWith(".js") || r.endsWith(".mjs")) return "application/javascript";
        if (r.equals("planet") || r.endsWith("/planet")) return "application/json"; // tilejson без расширения
        return "application/octet-stream";
    }

    private WebResourceResponse maybeServePathCached(Uri uri, String folder) {
        try {
            String path = uri.getPath();
            if (path == null || path.length() < 2) return null;
            String rel = path.substring(1);                 // убрать ведущий слэш
            rel = rel.replaceAll("[^A-Za-z0-9._/-]", "_");  // безопасно для ФС (пробелы в fontstack и т.п.)
            if (rel.isEmpty() || rel.contains("..")) return null;
            final File f = new File(getFilesDir(), "offline_tiles/" + folder + "/" + rel);
            final String ctype = resourceContentType(rel);
            if (f.exists() && f.length() > 0) {
                FileInputStream fis = new FileInputStream(f);
                java.util.HashMap<String, String> headers = new java.util.HashMap<String, String>();
                headers.put("Access-Control-Allow-Origin", "*");
                headers.put("Cache-Control", "max-age=86400");
                return new WebResourceResponse(ctype, null, 200, "OK", headers, fis);
            }
            final String urlStr = uri.toString();
            final String key = folder + "/" + rel;
            if (tileCacheInflight.add(key)) {
                tileCacheExec.execute(new Runnable() {
                    @Override public void run() {
                        try {
                            if (f.exists() && f.length() > 0) return;
                            java.net.URL url = new java.net.URL(urlStr);
                            java.net.HttpURLConnection conn = (java.net.HttpURLConnection) url.openConnection();
                            conn.setConnectTimeout(8000);
                            conn.setReadTimeout(12000);
                            conn.setRequestProperty("User-Agent", "EnduroLog-Android/1.2.16-beta (ru.endurolog.app)");
                            conn.setRequestProperty("Accept", "*/*");
                            int code = conn.getResponseCode();
                            if (code != 200) { conn.disconnect(); return; }
                            InputStream in = conn.getInputStream();
                            byte[] data = readAllBytes(in);
                            in.close();
                            conn.disconnect();
                            if (data == null || data.length == 0) return;
                            File dir = f.getParentFile();
                            if (dir != null && !dir.exists()) dir.mkdirs();
                            FileOutputStream fos = new FileOutputStream(f);
                            fos.write(data);
                            fos.close();
                        } catch (Exception ignored) {
                        } finally {
                            tileCacheInflight.remove(key);
                        }
                    }
                });
            }
            return null; // пусть WebView загрузит напрямую
        } catch (Exception ignored) {}
        return null;
    }

    private boolean isNetworkAvailable() {
        try {
            android.net.ConnectivityManager cm = (android.net.ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                android.net.Network n = cm.getActiveNetwork();
                if (n == null) return false;
                android.net.NetworkCapabilities cap = cm.getNetworkCapabilities(n);
                return cap != null && (cap.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI)
                        || cap.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR)
                        || cap.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET));
            } else {
                android.net.NetworkInfo ni = cm.getActiveNetworkInfo();
                return ni != null && ni.isConnected();
            }
        } catch (Exception ignored) {}
        return false;
    }

    private static byte[] readAllBytes(InputStream in) throws Exception {
        java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int r;
        while ((r = in.read(buf)) != -1) bos.write(buf, 0, r);
        return bos.toByteArray();
    }

    public File getOfflineTilesDir() { return new File(getFilesDir(), "offline_tiles"); }

    public void toast(final String msg) {
        runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
    }

    public String importPickedUriToFile(Uri uri, String destNamePrefix) {
        try {
            ContentResolver cr = getContentResolver();
            String ext = ".bin";
            String type = cr.getType(uri);
            if (type != null) {
                if (type.contains("jpeg") || type.contains("jpg")) ext = ".jpg";
                else if (type.contains("png")) ext = ".png";
                else if (type.contains("webp")) ext = ".webp";
                else if (type.contains("json")) ext = ".json";
                else if (type.contains("zip")) ext = ".zip";
            }
            String name = destNamePrefix + "_" + System.currentTimeMillis() + ext;
            File out = new File(getFilesDir(), name);
            InputStream in = cr.openInputStream(uri);
            if (in == null) return null;
            OutputStream os = new FileOutputStream(out);
            byte[] buf = new byte[8192];
            int r;
            while ((r = in.read(buf)) != -1) os.write(buf, 0, r);
            os.close();
            in.close();
            return out.getAbsolutePath();
        } catch (Exception e) {
            return null;
        }
    }

    public Uri saveToDownloads(File src, String mime, String displayName) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, displayName);
                values.put(MediaStore.Downloads.MIME_TYPE, mime);
                values.put(MediaStore.Downloads.IS_PENDING, 1);
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) return null;
                OutputStream os = getContentResolver().openOutputStream(uri);
                FileInputStream fis = new FileInputStream(src);
                byte[] buf = new byte[8192];
                int r;
                while ((r = fis.read(buf)) != -1) os.write(buf, 0, r);
                fis.close();
                os.close();
                values.clear();
                values.put(MediaStore.Downloads.IS_PENDING, 0);
                getContentResolver().update(uri, values, null, null);
                return uri;
            } else {
                File dl = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                if (!dl.exists()) dl.mkdirs();
                File dst = new File(dl, displayName);
                FileInputStream fis = new FileInputStream(src);
                FileOutputStream fos = new FileOutputStream(dst);
                byte[] buf = new byte[8192];
                int r;
                while ((r = fis.read(buf)) != -1) fos.write(buf, 0, r);
                fis.close();
                fos.close();
                return Uri.fromFile(dst);
            }
        } catch (Exception e) {
            return null;
        }
    }

    // ==================== BLE ====================

    public boolean isBleAvailable() {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return false;
            BluetoothManager bm = (BluetoothManager) getSystemService(Context.BLUETOOTH_SERVICE);
            return bm != null && bm.getAdapter() != null;
        } catch (Exception e) { return false; }
    }

    private boolean hasBlePermissions() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            boolean scan = checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED;
            boolean connect = checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
            return scan && connect;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private String[] missingBlePermissions() {
        ArrayList<String> need = new ArrayList<String>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            if (checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.BLUETOOTH_SCAN);
            if (checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.BLUETOOTH_CONNECT);
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.ACCESS_FINE_LOCATION);
        }
        return need.toArray(new String[0]);
    }

    private BluetoothAdapter getBtAdapter() {
        try {
            BluetoothManager bm = (BluetoothManager) getSystemService(Context.BLUETOOTH_SERVICE);
            return bm == null ? null : bm.getAdapter();
        } catch (Exception e) { return null; }
    }

    public String getBleStatusJson() {
        try {
            JSONObject o = new JSONObject();
            o.put("available", isBleAvailable());
            BluetoothAdapter a = getBtAdapter();
            o.put("enabled", a != null && a.isEnabled());
            o.put("scanning", bleScanning);
            o.put("mode", bleScanMode);
            o.put("lastError", bleLastError == null ? "" : bleLastError);
            o.put("hasPermissions", hasBlePermissions());
            return o.toString();
        } catch (Exception e) { return "{\"ok\":false}"; }
    }

    public String startBleScanFromWeb(int seconds) {
        return startBleScanInternal("bind", -1, null, seconds);
    }

    public String syncBleNowForMoto(int motorcycleId) {
        try {
            DBHelper helper = new DBHelper(this);
            android.database.sqlite.SQLiteDatabase db = helper.getReadableDatabase();
            android.database.Cursor c = db.rawQuery("SELECT ble_sensor_mac FROM motorcycles WHERE id=?", new String[]{String.valueOf(motorcycleId)});
            String mac = null;
            if (c.moveToFirst()) mac = c.getString(0);
            c.close();
            db.close();
            if (mac == null || mac.trim().isEmpty()) {
                return "{\"ok\":false,\"error\":\"Для этого мотоцикла не привязан BLE-датчик\"}";
            }
            return startBleScanInternal("sync", motorcycleId, mac.trim(), 5);
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + escJson(e.getMessage()) + "\"}";
        }
    }

    /** Live telemetry read while BLE modal is open: keeps scanning for up to 30s and updates JS on every packet. */
    public String startBleLiveReadForMoto(int motorcycleId, int seconds) {
        try {
            String mac = null;
            if (motorcycleId > 0) {
                DBHelper helper = new DBHelper(this);
                android.database.sqlite.SQLiteDatabase db = helper.getReadableDatabase();
                android.database.Cursor c = db.rawQuery("SELECT ble_sensor_mac FROM motorcycles WHERE id=?", new String[]{String.valueOf(motorcycleId)});
                if (c.moveToFirst()) mac = c.getString(0);
                c.close();
                db.close();
            }
            String targetMac = (mac == null || mac.trim().isEmpty()) ? null : mac.trim();
            return startBleScanInternal("live", motorcycleId, targetMac, seconds > 0 ? seconds : 30);
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"" + escJson(e.getMessage()) + "\"}";
        }
    }

    private void maybeAutoSyncActiveMoto() {
        try {
            if (bleScanning) return;
            if (!hasBlePermissions()) return; // no auto permission prompt on resume
            BluetoothAdapter a = getBtAdapter();
            if (a == null || !a.isEnabled()) return;
            if (webView == null) return;
            webView.evaluateJavascript("(function(){try{return (localStorage.getItem('endurolog_selected_moto')||'');}catch(e){return '';}})()", value -> {
                try {
                    String raw = value;
                    if (raw == null) return;
                    if (raw.startsWith("\"") && raw.endsWith("\"")) raw = raw.substring(1, raw.length()-1);
                    raw = raw.replace("\\\"", "").trim();
                    if (raw.isEmpty() || "null".equals(raw)) return;
                    int motoId = Integer.parseInt(raw);
                    DBHelper helper = new DBHelper(MainActivity.this);
                    android.database.sqlite.SQLiteDatabase db = helper.getReadableDatabase();
                    android.database.Cursor c = db.rawQuery("SELECT ble_sensor_mac FROM motorcycles WHERE id=?", new String[]{String.valueOf(motoId)});
                    String mac = null;
                    if (c.moveToFirst()) mac = c.getString(0);
                    c.close(); db.close();
                    if (mac != null && !mac.trim().isEmpty()) {
                        startBleScanInternal("sync", motoId, mac.trim(), 5);
                    }
                } catch (Exception ignored) {}
            });
        } catch (Exception ignored) {}
    }

    private synchronized String startBleScanInternal(String mode, int motoId, String targetMac, int seconds) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) {
                return "{\"ok\":false,\"error\":\"BLE-сканирование не поддерживается на этой версии Android\"}";
            }
            BluetoothAdapter adapter = getBtAdapter();
            if (adapter == null) return "{\"ok\":false,\"error\":\"Bluetooth не поддерживается на этом устройстве\"}";
            if (!adapter.isEnabled()) return "{\"ok\":false,\"error\":\"Bluetooth выключен. Включите Bluetooth и повторите.\"}";

            if (!hasBlePermissions()) {
                pendingBleMode = mode;
                pendingBleMotoId = motoId;
                pendingBleMac = targetMac;
                pendingBleSeconds = seconds;
                requestBlePermissions();
                return "{\"ok\":false,\"error\":\"Нужны разрешения Bluetooth/геолокации для сканирования. Подтвердите запрос.\"}";
            }

            BluetoothLeScanner scanner = adapter.getBluetoothLeScanner();
            if (scanner == null) return "{\"ok\":false,\"error\":\"BLE-сканер недоступен\"}";

            if (bleScanning) {
                // Allow replacing a short sync with a live read from the modal.
                if ("sync".equals(mode) && ("bind".equals(bleScanMode) || "live".equals(bleScanMode))) {
                    return "{\"ok\":false,\"error\":\"Идёт BLE-сессия. Дождитесь окончания.\"}";
                }
                stopBleScan(false);
            }

            bleScanner = scanner;
            bleScanMode = mode;
            bleTargetMotoId = motoId;
            bleTargetMac = targetMac;
            bleLastError = "";
            bleScanResults.clear();

            final int durationSec = Math.max(2, Math.min(seconds, 30));
            bleScanCallback = new ScanCallback() {
                @Override
                public void onScanResult(int callbackType, ScanResult result) { handleScanResult(result); }
                @Override
                public void onBatchScanResults(List<ScanResult> results) {
                    if (results != null) for (ScanResult r : results) handleScanResult(r);
                }
                @Override
                public void onScanFailed(int errorCode) {
                    bleLastError = "Ошибка сканирования BLE: " + errorCode;
                    stopBleScan(false);
                    notifyBleEvent("error", bleLastError);
                }
            };

            List<ScanFilter> filters = new ArrayList<ScanFilter>();
            // "live" can be filtered by target MAC (bound sensor) or scan all (bind mode in modal).
            if (("sync".equals(mode) || "live".equals(mode)) && targetMac != null && !targetMac.isEmpty()) {
                try {
                    ScanFilter f = new ScanFilter.Builder().setDeviceAddress(targetMac).build();
                    filters.add(f);
                } catch (Exception ignored) { }
            }
            ScanSettings settings = new ScanSettings.Builder()
                    .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                    .setReportDelay(0)
                    .build();
            bleScanning = true;
            if (filters.isEmpty()) scanner.startScan(bleScanCallback);
            else scanner.startScan(filters, settings, bleScanCallback);
            notifyBleEvent("started", mode);

            if (bleStopRunnable != null) mainHandler.removeCallbacks(bleStopRunnable);
            bleStopRunnable = new Runnable() {
                @Override public void run() {
                    if (bleScanning) {
                        stopBleScan(true);
                        notifyBleEvent("timeout", mode);
                    }
                }
            };
            mainHandler.postDelayed(bleStopRunnable, durationSec * 1000L);

            JSONObject ok = new JSONObject();
            ok.put("ok", true);
            ok.put("mode", mode);
            ok.put("seconds", durationSec);
            return ok.toString();
        } catch (SecurityException se) {
            bleLastError = "Нет разрешения на BLE-сканирование";
            return "{\"ok\":false,\"error\":\"Нет разрешения на BLE-сканирование\"}";
        } catch (Exception e) {
            bleLastError = e.getMessage();
            return "{\"ok\":false,\"error\":\"" + escJson(e.getMessage()) + "\"}";
        }
    }

    private void requestBlePermissions() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
        String[] need = missingBlePermissions();
        if (need.length == 0) return;
        try { requestPermissions(need, BLE_PERM_REQUEST); }
        catch (Exception e) { bleLastError = "Не удалось запросить разрешения: " + e.getMessage(); }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == BLE_PERM_REQUEST) {
            boolean ok = true;
            if (grantResults == null || grantResults.length == 0) ok = false;
            else { for (int r : grantResults) if (r != PackageManager.PERMISSION_GRANTED) { ok = false; break; } }
            if (ok) {
                final String mode = pendingBleMode;
                final int motoId = pendingBleMotoId;
                final String mac = pendingBleMac;
                final int sec = pendingBleSeconds;
                pendingBleMode = ""; pendingBleMac = null; pendingBleMotoId = -1; pendingBleSeconds = 0;
                if (mode != null && !mode.isEmpty()) {
                    mainHandler.post(() -> startBleScanInternal(mode, motoId, mac, sec > 0 ? sec : 10));
                }
            } else {
                bleLastError = "Разрешение Bluetooth/геолокации не выдано";
                notifyBleEvent("error", bleLastError);
            }
        } else if (requestCode == TRACK_PERM_REQUEST) {
            boolean granted = hasLocationPermission();
            final String action = pendingTrackAction;
            final int motoId = pendingStartMotoId;
            pendingTrackAction = "";
            pendingStartMotoId = 0;
            if (granted) {
                if ("start".equals(action)) {
                    startTrackService(motoId);
                } else if ("locate".equals(action)) {
                    new AndroidBridge(this, webView, new DBHelper(this)).getCurrentLocation();
                }
            } else {
                notifyTrackStartResult(false, "Разрешение на геолокацию не выдано");
                notifyTrackPermissionResult(false, "Разрешение на геолокацию не выдано");
            }
            try {
                webView.evaluateJavascript("(function(){try{window.onTrackPermissions && window.onTrackPermissions();}catch(e){}})()", null);
            } catch (Exception ignored) {}
        }
    }

    public synchronized void stopBleScan(boolean silent) {
        try {
            if (bleStopRunnable != null) { mainHandler.removeCallbacks(bleStopRunnable); bleStopRunnable = null; }
            if (bleScanner != null && bleScanCallback != null && bleScanning) {
                try { bleScanner.stopScan(bleScanCallback); } catch (Exception ignored) {}
            }
        } catch (Exception ignored) {}
        bleScanning = false;
    }

    private void handleScanResult(ScanResult result) {
        try {
            if (result == null || result.getScanRecord() == null) return;
            android.bluetooth.le.ScanRecord rec = result.getScanRecord();
            byte[] data = rec.getManufacturerSpecificData(0xFFFF);
            if (data == null || data.length < 10) return;
            // Signature 'E','L'
            if ((data[0] & 0xFF) != 0x45 || (data[1] & 0xFF) != 0x4C) return;

            long totalSeconds = ((long)(data[2] & 0xFF))
                    | ((long)(data[3] & 0xFF) << 8)
                    | ((long)(data[4] & 0xFF) << 16)
                    | ((long)(data[5] & 0xFF) << 24);
            int currentRpm = (data[6] & 0xFF) | ((data[7] & 0xFF) << 8);
            int batteryPercent = data[8] & 0xFF;
            int engineStatus = data[9] & 0xFF;

            String mac = result.getDevice() != null ? result.getDevice().getAddress() : null;
            if (mac == null || mac.isEmpty()) return;
            String name = rec.getDeviceName();
            if (name == null || name.isEmpty()) {
                try { name = result.getDevice().getName(); } catch (Exception ignored) { name = null; }
            }
            if (name == null || name.isEmpty()) name = "EnduroLog-HM";

            JSONObject o = new JSONObject();
            o.put("name", name);
            o.put("mac", mac);
            o.put("totalSeconds", totalSeconds);
            double hours = Math.round((totalSeconds / 3600.0) * 10.0) / 10.0;
            o.put("hours", hours);
            o.put("currentRpm", currentRpm);
            o.put("batteryPercent", batteryPercent);
            o.put("engineStatus", engineStatus);
            o.put("rssi", result.getRssi());
            o.put("seenAt", System.currentTimeMillis());

            bleScanResults.put(mac.toUpperCase(), o);
            notifyBleFound(o);

            if ("sync".equals(bleScanMode)) {
                String target = bleTargetMac == null ? "" : bleTargetMac.trim().toUpperCase();
                if (!target.isEmpty() && target.equals(mac.toUpperCase())) {
                    applyBleSyncToMoto(bleTargetMotoId, totalSeconds, batteryPercent, mac);
                    stopBleScan(false);
                    notifyBleEvent("synced", mac);
                }
            } else if ("live".equals(bleScanMode)) {
                // Live modal mode: keep scanning for 30s, update DB/UI on every matching packet.
                String target = bleTargetMac == null ? "" : bleTargetMac.trim().toUpperCase();
                if (target.isEmpty() || target.equals(mac.toUpperCase())) {
                    if (bleTargetMotoId > 0) {
                        applyBleSyncToMoto(bleTargetMotoId, totalSeconds, batteryPercent, mac);
                    }
                    notifyBleEvent("live", mac);
                }
            }
        } catch (Exception ignored) {}
    }

    private void applyBleSyncToMoto(int motoId, long totalSeconds, int batteryPercent, String mac) {
        try {
            DBHelper helper = new DBHelper(this);
            android.database.sqlite.SQLiteDatabase db = helper.getWritableDatabase();
            double hours = Math.round((totalSeconds / 3600.0) * 10.0) / 10.0;
            double currentHours = 0;
            android.database.Cursor c = db.rawQuery("SELECT hours FROM motorcycles WHERE id=?", new String[]{String.valueOf(motoId)});
            if (c.moveToFirst()) currentHours = c.getDouble(0);
            c.close();

            android.content.ContentValues v = new android.content.ContentValues();
            if (hours >= currentHours) v.put("hours", hours); // do not decrease
            v.put("ble_battery", Math.max(0, Math.min(100, batteryPercent)));
            v.put("ble_last_sync", nowIso());
            if (mac != null && !mac.trim().isEmpty()) v.put("ble_sensor_mac", mac.trim());
            db.update("motorcycles", v, "id=?", new String[]{String.valueOf(motoId)});
            db.close();

            bleLastSyncEpoch = System.currentTimeMillis();
            checkMotoMaintenanceAndNotify(motoId);
        } catch (Exception e) {
            bleLastError = "Ошибка синхронизации: " + e.getMessage();
        }
    }

    private void checkMotoMaintenanceAndNotify(int motoId) {
        try {
            DBHelper helper = new DBHelper(this);
            android.database.sqlite.SQLiteDatabase db = helper.getReadableDatabase();
            android.database.Cursor mc = db.rawQuery("SELECT model, hours FROM motorcycles WHERE id=?", new String[]{String.valueOf(motoId)});
            if (!mc.moveToFirst()) { mc.close(); db.close(); return; }
            String model = mc.getString(0);
            double motoHours = mc.getDouble(1);
            mc.close();
            android.database.Cursor c = db.rawQuery("SELECT title, hours, next_hours_interval FROM maintenance_records WHERE motorcycle_id=? AND next_hours_interval IS NOT NULL AND next_hours_interval>0", new String[]{String.valueOf(motoId)});
            while (c.moveToNext()) {
                String title = c.getString(0);
                double baseHours = c.isNull(1) ? 0 : c.getDouble(1);
                double interval = c.getDouble(2);
                double dueAt = baseHours + interval;
                double left = dueAt - motoHours;
                if (left <= 1.0) {
                    String text;
                    if (left <= 0) text = "Пора ТО: " + title + " (переработка " + String.format(java.util.Locale.US, "%.1f", Math.abs(left)) + " м/ч).";
                    else text = "Скоро ТО: " + title + " (осталось " + String.format(java.util.Locale.US, "%.1f", left) + " м/ч).";
                    sendLocalNotification(5000 + motoId, "EnduroLog: ТО для " + (model == null ? "мотоцикла" : model), text);
                    break;
                }
            }
            c.close();
            db.close();
        } catch (Exception ignored) {}
    }

    private void sendLocalNotification(int id, String title, String text) {
        try {
            android.app.NotificationManager nm = (android.app.NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                android.app.NotificationChannel ch = new android.app.NotificationChannel(ReminderReceiver.CHANNEL_ID, "Напоминания о ТО", android.app.NotificationManager.IMPORTANCE_DEFAULT);
                ch.setDescription("Плановые напоминания по обслуживанию");
                nm.createNotificationChannel(ch);
            }
            Intent open = new Intent(this, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int flags = android.app.PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= android.app.PendingIntent.FLAG_IMMUTABLE;
            android.app.PendingIntent pi = android.app.PendingIntent.getActivity(this, id, open, flags);
            android.app.Notification.Builder b;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) b = new android.app.Notification.Builder(this, ReminderReceiver.CHANNEL_ID);
            else b = new android.app.Notification.Builder(this);
            b.setSmallIcon(android.R.drawable.ic_menu_manage)
                    .setContentTitle(title)
                    .setContentText(text)
                    .setStyle(new android.app.Notification.BigTextStyle().bigText(text))
                    .setAutoCancel(true)
                    .setContentIntent(pi);
            nm.notify(id, b.build());
        } catch (Exception ignored) {}
    }

    public void showServiceNotification(String title, String text) {
        try {
            if (title == null) title = "EnduroLog: напоминание о ТО";
            if (text == null) text = "";
            int id = 7000 + Math.abs((title + text).hashCode() % 1000);
            sendLocalNotification(id, title, text);
        } catch (Exception ignored) {}
    }

    private String nowIso() {
        try {
            java.text.SimpleDateFormat sdf = new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", java.util.Locale.US);
            return sdf.format(new java.util.Date());
        } catch (Exception e) {
            return new java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.US).format(new java.util.Date());
        }
    }

    public String getBleScanResultsJson() {
        try {
            JSONArray arr = new JSONArray();
            synchronized (bleScanResults) { for (JSONObject o : bleScanResults.values()) arr.put(o); }
            return arr.toString();
        } catch (Exception e) { return "[]"; }
    }

    private void notifyBleFound(final JSONObject o) {
        if (webView == null) return;
        final String json = o.toString();
        runOnUiThread(() -> {
            try { webView.evaluateJavascript("window.onBleDeviceFound && window.onBleDeviceFound(" + JSONObject.quote(json) + ")", null); }
            catch (Exception ignored) {}
        });
    }

    private void notifyBleEvent(final String type, final String message) {
        if (webView == null) return;
        runOnUiThread(() -> {
            try {
                JSONObject o = new JSONObject();
                o.put("type", type);
                o.put("message", message == null ? "" : message);
                o.put("mode", bleScanMode == null ? "" : bleScanMode);
                o.put("scanning", bleScanning);
                webView.evaluateJavascript("window.onBleScanEvent && window.onBleScanEvent(" + JSONObject.quote(o.toString()) + ")", null);
            } catch (Exception ignored) {}
        });
    }

    private String escJson(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ").replace("\r", " ");
    }
}
