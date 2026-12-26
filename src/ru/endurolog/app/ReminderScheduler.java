package ru.endurolog.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.os.Build;

public class ReminderScheduler {
    public static void scheduleReminder(Context context, int recordId, String title, String text, long triggerAtMillis) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = pendingIntent(context, recordId, title, text);
        if (triggerAtMillis < System.currentTimeMillis() + 60000) triggerAtMillis = System.currentTimeMillis() + 60000;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi);
            } else {
                am.set(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi);
            }
        } catch (Exception ignored) {}
    }

    public static void cancelReminder(Context context, int recordId) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = pendingIntent(context, recordId, "EnduroLog", "");
        am.cancel(pi);
    }

    private static PendingIntent pendingIntent(Context context, int recordId, String title, String text) {
        Intent i = new Intent(context, ReminderReceiver.class);
        i.putExtra("title", title);
        i.putExtra("text", text);
        i.putExtra("notif_id", 1000 + recordId);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(context, 1000 + recordId, i, flags);
    }

    public static void rescheduleAll(Context context) {
        DBHelper helper = new DBHelper(context);
        SQLiteDatabase db = helper.getReadableDatabase();
        long now = System.currentTimeMillis();
        Cursor c = db.rawQuery("SELECT m.id, m.motorcycle_id, m.title, m.date, m.next_days_interval, m.reminder_enabled, b.model " +
                "FROM maintenance_records m JOIN motorcycles b ON b.id=m.motorcycle_id " +
                "WHERE m.reminder_enabled=1 AND m.next_days_interval IS NOT NULL AND m.next_days_interval>0", null);
        while (c.moveToNext()) {
            int recId = c.getInt(0);
            String titleText = c.getString(2);
            String date = c.getString(3);
            int days = c.getInt(4);
            String model = c.getString(6);
            long base = now;
            try {
                if (date != null && date.length() >= 10) {
                    java.text.SimpleDateFormat sdf = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US);
                    sdf.setLenient(true);
                    java.util.Date d = sdf.parse(date.substring(0,10));
                    if (d != null) base = d.getTime();
                }
            } catch (Exception ignored) {}
            long trigger = base + days * 24L * 60L * 60L * 1000L;
            if (trigger < now + 60000) trigger = now + 60000;
            scheduleReminder(context, recId, "EnduroLog: пора ТО - " + model, "Работа: " + titleText + ". Запланировано через " + days + " дн. от " + (date == null ? "даты записи" : date) + ".", trigger);
        }
        c.close();
        db.close();
    }
}
