package ru.endurolog.app;

import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/** Lightweight beta diagnostics logger: ring buffer + local file + Downloads export. */
public final class BetaLogger {
    private static final String TAG = "BetaLogger";
    private static final String LOCAL_FILE = "beta_current.log";
    private static final int MAX_EVENTS = 500;
    private static final Object LOCK = new Object();
    private static Context appContext;
    private static final ArrayDeque<String> RING = new ArrayDeque<String>();
    private static Thread.UncaughtExceptionHandler previousHandler;
    private static boolean handlerInstalled = false;

    private BetaLogger() {}

    public static void init(Context context) {
        boolean first = appContext == null;
        if (context != null) {
            try { appContext = context.getApplicationContext(); } catch (Exception ignored) {}
        }
        if (first && appContext != null) {
            log("INIT", "BetaLogger initialized (" + appContext.getPackageName() + ")");
            logMemory("INIT");
        }
    }

    private static String stamp() {
        return new SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US).format(new Date());
    }

    private static String fileStamp() {
        return new SimpleDateFormat("yyyy-MM-dd_HH-mm-ss", Locale.US).format(new Date());
    }

    public static void log(String module, String message) {
        String line = stamp() + " | " + safe(module) + " | " + safe(message);
        synchronized (LOCK) {
            RING.addLast(line);
            while (RING.size() > MAX_EVENTS) RING.pollFirst();
            if (appContext != null) {
                try {
                    File dir = appContext.getFilesDir();
                    if (dir != null) {
                        File f = new File(dir, LOCAL_FILE);
                        FileOutputStream fos = new FileOutputStream(f, true);
                        fos.write((line + "\n").getBytes("UTF-8"));
                        fos.close();
                    }
                } catch (Exception ignored) {}
            }
        }
    }

    public static void log(String module, Throwable t) {
        log(module, t == null ? "" : t.toString() + "\n" + stackToString(t));
    }

    public static void logMemory(String module) {
        try {
            Runtime r = Runtime.getRuntime();
            long max = r.maxMemory() / (1024L * 1024L);
            long total = r.totalMemory() / (1024L * 1024L);
            long free = r.freeMemory() / (1024L * 1024L);
            log(module, "MEMORY max=" + max + "MB total=" + total + "MB free=" + free + "MB used=" + (total - free) + "MB");
        } catch (Exception ignored) {}
    }

    private static String safe(String s) {
        if (s == null) return "";
        return s.replace("\r", " ").replace("\n", "\\n");
    }

    public static String stackToString(Throwable t) {
        if (t == null) return "";
        try {
            StringWriter sw = new StringWriter();
            PrintWriter pw = new PrintWriter(sw);
            t.printStackTrace(pw);
            pw.flush();
            return sw.toString();
        } catch (Exception e) { return String.valueOf(t); }
    }

    private static String[] lastLines(int count) {
        synchronized (LOCK) {
            List<String> all = new ArrayList<String>(RING);
            int from = Math.max(0, all.size() - count);
            return all.subList(from, all.size()).toArray(new String[0]);
        }
    }

    /** Reads the complete local log file; falls back to the in-memory ring. */
    private static String readCurrentLog() {
        StringBuilder sb = new StringBuilder();
        if (appContext != null) {
            try {
                File dir = appContext.getFilesDir();
                if (dir != null) {
                    File f = new File(dir, LOCAL_FILE);
                    if (f.exists()) {
                        java.io.FileInputStream in = new java.io.FileInputStream(f);
                        try {
                            byte[] buf = new byte[8192];
                            int n;
                            while ((n = in.read(buf)) > 0) sb.append(new String(buf, 0, n, "UTF-8"));
                        } finally {
                            in.close();
                        }
                    }
                }
            } catch (Exception e) {
                sb.setLength(0);
            }
        }
        if (sb.length() == 0) {
            for (String line : lastLines(MAX_EVENTS)) sb.append(line).append('\n');
        }
        return sb.toString();
    }

    private static Uri writeToDownloads(String displayName, String content) {
        if (appContext == null) return null;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, displayName);
                v.put(MediaStore.Downloads.MIME_TYPE, "text/plain");
                v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri uri = appContext.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) return null;
                OutputStream out = appContext.getContentResolver().openOutputStream(uri);
                if (out == null) return null;
                out.write(content.getBytes("UTF-8"));
                out.close();
                return uri;
            } else {
                File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                if (dir == null) return null;
                if (!dir.exists()) dir.mkdirs();
                File f = new File(dir, displayName);
                FileOutputStream out = new FileOutputStream(f);
                out.write(content.getBytes("UTF-8"));
                out.close();
                return Uri.fromFile(f);
            }
        } catch (Exception e) {
            log(TAG, "export failed: " + e);
            return null;
        }
    }

    /** Saves current local log to Download and returns the file name (empty on failure). */
    public static String exportLogToDownloads(String prefix) {
        String p = (prefix == null || prefix.trim().isEmpty()) ? "EnduroLog_log" : prefix.trim();
        String name = p + "_v1.2.14-beta_" + fileStamp() + ".txt";
        Uri uri = writeToDownloads(name, readCurrentLog());
        log(TAG, "export " + name + " -> " + (uri == null ? "FAILED" : "OK"));
        return uri == null ? "" : name;
    }

    /** Crash dump: stack trace, device info and last 100 log lines. */
    public static void saveCrashDump(Throwable t) {
        String name = "EnduroLog_CRASH_v1.2.14-beta_" + fileStamp() + ".txt";
        StringBuilder sb = new StringBuilder();
        sb.append("EnduroLog beta crash report\n");
        sb.append("time: ").append(stamp()).append('\n');
        sb.append("device: ").append(Build.MANUFACTURER).append(' ').append(Build.MODEL).append('\n');
        sb.append("android: ").append(Build.VERSION.RELEASE).append(" (API ").append(Build.VERSION.SDK_INT).append(")\n");
        sb.append("package: ").append(appContext == null ? "?" : appContext.getPackageName()).append('\n');
        sb.append("\n=== EXCEPTION ===\n").append(stackToString(t)).append('\n');
        sb.append("=== LAST 100 LOG LINES ===\n");
        String[] lines = lastLines(100);
        for (String line : lines) sb.append(line).append('\n');
        writeToDownloads(name, sb.toString());
        log(TAG, "crash dump " + name);
    }

    /** Installs a global crash handler; safe to call from multiple components. */
    public static synchronized void installCrashHandler(Context context) {
        init(context);
        if (handlerInstalled) return;
        previousHandler = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
            @Override public void uncaughtException(Thread thread, Throwable throwable) {
                try { saveCrashDump(throwable); } catch (Exception ignored) {}
                Thread.UncaughtExceptionHandler prev = previousHandler;
                if (prev != null) prev.uncaughtException(thread, throwable);
                else System.exit(1);
            }
        });
        handlerInstalled = true;
        log(TAG, "crash handler installed");
    }
}
