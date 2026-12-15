package app.makerplace.boox

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONObject

/**
 * Due-date reminders (Stage C item 26), phone shell only.
 *
 * Inexact alarms via AlarmManager.setAndAllowWhileIdle: no
 * SCHEDULE_EXACT_ALARM permission, delivery may drift a few
 * minutes, which is fine for a 09:00 due-date nudge. The
 * scheduled set is persisted in SharedPreferences so the shell
 * can re-arm it on launch; alarms do not survive a reboot and
 * there is deliberately no boot receiver (RECEIVE_BOOT_COMPLETED
 * is outside this build's permission budget), so opening the app
 * after a reboot is the reschedule point — JS also re-syncs the
 * full set from the workspace on launch.
 */
object ReminderStore {
    private const val PREFS = "makerplace-reminders"
    private const val KEY_SET = "set"
    const val CHANNEL_ID = "due-dates"
    const val EXTRA_ID = "reminder_id"
    const val EXTRA_TITLE = "reminder_title"
    const val EXTRA_BODY = "reminder_body"

    private fun load(context: Context): JSONObject {
        val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_SET, null) ?: return JSONObject()
        return try { JSONObject(raw) } catch (e: Exception) { JSONObject() }
    }

    private fun save(context: Context, set: JSONObject) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KEY_SET, set.toString()).apply()
    }

    private fun pendingIntent(
        context: Context, id: String, title: String, body: String
    ): PendingIntent {
        val intent = Intent(context, ReminderReceiver::class.java).apply {
            putExtra(EXTRA_ID, id)
            putExtra(EXTRA_TITLE, title)
            putExtra(EXTRA_BODY, body)
        }
        return PendingIntent.getBroadcast(
            context, id.hashCode(), intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }

    fun schedule(context: Context, id: String, atMs: Long, title: String, body: String) {
        if (atMs <= System.currentTimeMillis()) {
            cancel(context, id)
            return
        }
        val set = load(context)
        set.put(id, JSONObject().put("at", atMs).put("title", title).put("body", body))
        save(context, set)
        arm(context, id, atMs, title, body)
    }

    fun cancel(context: Context, id: String) {
        val set = load(context)
        if (set.has(id)) {
            set.remove(id)
            save(context, set)
        }
        try {
            val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            am.cancel(pendingIntent(context, id, "", ""))
        } catch (e: Exception) { /* nothing armed */ }
    }

    /** Re-arm every still-future reminder; drop elapsed ones. */
    fun rescheduleAll(context: Context) {
        val set = load(context)
        val now = System.currentTimeMillis()
        val keep = JSONObject()
        val keys = set.keys()
        while (keys.hasNext()) {
            val id = keys.next()
            val rec = set.optJSONObject(id) ?: continue
            val at = rec.optLong("at", 0L)
            if (at > now) {
                keep.put(id, rec)
                arm(context, id, at, rec.optString("title"), rec.optString("body"))
            }
        }
        save(context, keep)
    }

    private fun arm(context: Context, id: String, atMs: Long, title: String, body: String) {
        try {
            val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            am.setAndAllowWhileIdle(
                AlarmManager.RTC_WAKEUP, atMs,
                pendingIntent(context, id, title, body)
            )
        } catch (e: Exception) { /* alarm unavailable: in-app overdue state still shows */ }
    }

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT < 26) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE)
            as NotificationManager
        if (nm.getNotificationChannel(CHANNEL_ID) == null) {
            nm.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ID, "Due dates", NotificationManager.IMPORTANCE_DEFAULT
                ).apply { description = "Checklist and timeline due-date reminders" }
            )
        }
    }
}

/** Fires at the due time and posts the notification. */
class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getStringExtra(ReminderStore.EXTRA_ID) ?: return
        val title = intent.getStringExtra(ReminderStore.EXTRA_TITLE)
            ?: "Maker Place — due today"
        val body = intent.getStringExtra(ReminderStore.EXTRA_BODY) ?: ""
        // One-shot: forget it so a later rescheduleAll cannot re-arm it.
        ReminderStore.cancel(context, id)
        ReminderStore.ensureChannel(context)
        val open = PendingIntent.getActivity(
            context, id.hashCode(),
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(context, ReminderStore.CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION") Notification.Builder(context)
        }
        val notification = builder
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE)
                as NotificationManager
            nm.notify(id.hashCode(), notification)
        } catch (e: Exception) { /* notifications off: nothing to do */ }
    }
}
