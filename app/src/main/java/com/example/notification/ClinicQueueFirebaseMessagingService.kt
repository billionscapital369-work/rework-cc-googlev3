package com.example.notification

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.example.util.KannadaVoiceAlertHelper
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

class ClinicQueueFirebaseMessagingService : FirebaseMessagingService() {

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        Log.d(TAG, "Refreshed FCM registration token")
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .edit()
            .putString(KEY_FCM_TOKEN, token)
            .apply()
    }

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        super.onMessageReceived(remoteMessage)
        Log.d(TAG, "FCM message received from: ${remoteMessage.from}, data=${remoteMessage.data}")

        val data = remoteMessage.data
        val messageType = data["type"] ?: "KANNADA_VOICE_ALERT"
        if (messageType != "KANNADA_VOICE_ALERT" && remoteMessage.notification == null) return

        val queueEventId = data["queueEventId"]?.takeIf { it.isNotBlank() }
            ?: "${data["appointmentId"].orEmpty()}_${data["queuePosition"].orEmpty()}"
        val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        val seenIds = prefs.getStringSet(KEY_ALERTED_EVENTS, emptySet()).orEmpty().toMutableSet()
        if (queueEventId.isNotBlank() && seenIds.contains(queueEventId)) {
            Log.d(TAG, "Skipping duplicate voice alert for queueEventId=$queueEventId")
            return
        }
        if (queueEventId.isNotBlank()) {
            seenIds.add(queueEventId)
            val trimmed = seenIds.toList().takeLast(50).toSet()
            prefs.edit().putStringSet(KEY_ALERTED_EVENTS, trimmed).apply()
        }

        val patientName = data["patientName"] ?: ""
        val queueLabel = data["queueLabel"] ?: ""
        val clinicName = data["clinicName"] ?: "ClinicQueue"
        val announcementText = data["audioText"] ?: KannadaVoiceAlertHelper.DEFAULT_ANNOUNCEMENT

        val hasNotifPermission = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        val areNotificationsEnabled = NotificationManagerCompat.from(this).areNotificationsEnabled()

        if (hasNotifPermission && areNotificationsEnabled) {
            KannadaVoiceAlertHelper.showPatientNotification(
                context = applicationContext,
                patientName = patientName,
                queueLabel = queueLabel,
                clinicName = clinicName,
                announcementText = announcementText,
            )
        } else {
            Log.i(TAG, "Notification skipped: OS permission/notifications disabled on patient device.")
        }

        // Play Kannada voice announcement on the patient's own device only when permitted by ringer mode
        KannadaVoiceAlertHelper.playReadinessAlert(
            context = applicationContext,
            customText = announcementText,
            forceEvenIfSilent = false,
        )
    }

    companion object {
        private const val TAG = "CQFirebaseMsgService"
        const val PREFS_NAME = "clinic_fcm_prefs"
        const val KEY_FCM_TOKEN = "fcm_token"
        const val KEY_ALERTED_EVENTS = "alerted_event_ids"
    }
}

