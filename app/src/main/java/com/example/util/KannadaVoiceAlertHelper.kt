package com.example.util

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.util.Log
import androidx.core.app.NotificationCompat
import com.example.MainActivity
import java.util.Locale

object KannadaVoiceAlertHelper {
    private const val TAG = "KannadaVoiceAlert"
    const val CHANNEL_ID = "clinic_queue_voice_alerts"
    const val DEFAULT_ANNOUNCEMENT = "ನಿಮ್ಮ ಸರದಿ ಬಂದಿದೆ, ದಯವಿಟ್ಟು ಸಿದ್ಧರಾಗಿ."

    private var tts: TextToSpeech? = null
    private var isKannadaAvailable = false
    private var isReady = false

    fun init(context: Context, onReady: ((Boolean) -> Unit)? = null) {
        if (tts == null) {
            tts = TextToSpeech(context.applicationContext) { status ->
                if (status == TextToSpeech.SUCCESS) {
                    val knLocale = Locale("kn", "IN")
                    val result = tts?.setLanguage(knLocale)
                    isKannadaAvailable = (result != TextToSpeech.LANG_MISSING_DATA && result != TextToSpeech.LANG_NOT_SUPPORTED)
                    if (!isKannadaAvailable) {
                        Log.w(TAG, "Kannada TTS data not installed or supported. Attempting fallback language.")
                        tts?.setLanguage(Locale.getDefault())
                    }
                    isReady = true
                    onReady?.invoke(isKannadaAvailable)
                } else {
                    Log.e(TAG, "TTS Initialization failed with status: $status")
                    isReady = false
                    onReady?.invoke(false)
                }
            }
        } else {
            onReady?.invoke(isKannadaAvailable)
        }
    }

    /**
     * Checks if the device allows audible voice playback (respects silent mode and DND).
     */
    fun canPlayAudio(context: Context): Boolean {
        val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return true
        return audioManager.ringerMode == AudioManager.RINGER_MODE_NORMAL
    }

    /**
     * Attempts to speak the announcement if permitted by device ringer mode and TTS engine.
     * Returns true if speech was enqueued, false if blocked by silent mode or TTS failure.
     */
    fun playReadinessAlert(
        context: Context,
        customText: String = DEFAULT_ANNOUNCEMENT,
        forceEvenIfSilent: Boolean = false,
    ): Boolean {
        if (!forceEvenIfSilent && !canPlayAudio(context)) {
            Log.i(TAG, "Audio playback skipped: Device is in Silent or Vibrate mode.")
            return false
        }
        try {
            if (tts == null || !isReady) {
                init(context) { knAvailable ->
                    if (isReady && (forceEvenIfSilent || canPlayAudio(context))) {
                        tts?.speak(customText, TextToSpeech.QUEUE_FLUSH, null, "queue_readiness_${System.currentTimeMillis()}")
                    }
                }
                return true
            }
            Handler(Looper.getMainLooper()).postDelayed({
                try {
                    tts?.speak(customText, TextToSpeech.QUEUE_FLUSH, null, "queue_readiness_${System.currentTimeMillis()}")
                } catch (e: Exception) {
                    Log.e(TAG, "Failed to speak alert", e)
                }
            }, 50L)
            return true
        } catch (e: Exception) {
            Log.e(TAG, "Error playing Kannada voice alert", e)
            return false
        }
    }

    /**
     * Posts a heads-up Android notification on the patient's device with the Kannada announcement.
     */
    fun showPatientNotification(
        context: Context,
        patientName: String,
        queueLabel: String,
        clinicName: String,
        announcementText: String = DEFAULT_ANNOUNCEMENT,
    ) {
        try {
            val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    "ClinicQueue Patient Alerts",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "Urgent queue readiness and turn notifications for patients"
                    enableVibration(true)
                    vibrationPattern = longArrayOf(0, 350, 150, 350)
                    setSound(
                        android.provider.Settings.System.DEFAULT_NOTIFICATION_URI,
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_COMMUNICATION_INSTANT)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build()
                    )
                }
                notificationManager.createNotificationChannel(channel)
            }

            val launchIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val pendingIntent = PendingIntent.getActivity(
                context,
                0,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val title = if (queueLabel.isNotBlank()) "ಸರದಿ $queueLabel • $clinicName" else "ನಿಮ್ಮ ಸರದಿ ಬಂದಿದೆ • $clinicName"
            val body = if (patientName.isNotBlank()) "$patientName ಅವರೇ, $announcementText" else announcementText

            val notification = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText("$body\n(Your turn is arriving next, please be prepared.)"))
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setAutoCancel(true)
                .setContentIntent(pendingIntent)
                .setVibrate(longArrayOf(0, 350, 150, 350))
                .build()

            notificationManager.notify((System.currentTimeMillis() % 10000).toInt(), notification)
        } catch (e: Exception) {
            Log.e(TAG, "Error displaying patient alert notification", e)
        }
    }

    fun shutdown() {
        try {
            tts?.stop()
            tts?.shutdown()
            tts = null
            isReady = false
            isKannadaAvailable = false
        } catch (_: Exception) {}
    }
}
