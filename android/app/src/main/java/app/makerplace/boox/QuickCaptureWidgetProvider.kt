package app.makerplace.boox

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.RemoteViews

/**
 * Home-screen quick-capture widget (Stage B item 16): Note and Photo
 * buttons that launch MainActivity with the same mp_action extras the
 * static app shortcuts use ("quick-note" / "quick-photo"), so the
 * existing JS intake (MPAndroid.consumeAction) handles them unchanged
 * on both cold start and warm onNewIntent. No new permissions.
 */
class QuickCaptureWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        for (id in appWidgetIds) {
            val views = RemoteViews(context.packageName, R.layout.widget_quick_capture)
            views.setOnClickPendingIntent(
                R.id.widget_note,
                actionIntent(context, "quick-note", 101)
            )
            views.setOnClickPendingIntent(
                R.id.widget_photo,
                actionIntent(context, "quick-photo", 102)
            )
            // Tapping the widget body (outside the buttons) just opens the app.
            views.setOnClickPendingIntent(
                R.id.widget_root,
                actionIntent(context, null, 100)
            )
            appWidgetManager.updateAppWidget(id, views)
        }
    }

    private fun actionIntent(context: Context, action: String?, requestCode: Int): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
            // Distinct data URI per action: extras alone do not
            // distinguish PendingIntents, so without this the Note and
            // Photo buttons would share one intent.
            data = Uri.parse("makerplace://widget/" + (action ?: "open"))
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            if (action != null) putExtra("mp_action", action)
        }
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
    }
}
