package com.example.auth

import android.app.Activity
import android.content.Intent
import android.util.Log
import androidx.activity.result.IntentSenderRequest
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.Scope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

sealed interface DriveAuthOutcome {
    data class Authorized(val accessToken: String, val email: String) : DriveAuthOutcome
    data class ResolutionRequired(val intentSenderRequest: IntentSenderRequest) : DriveAuthOutcome
    data class Failed(val message: String) : DriveAuthOutcome
}

/**
 * Handles genuine per-clinic Google Drive OAuth 2.0 authorization on Android using
 * Google Play Services `Identity.getAuthorizationClient(activity)`.
 * Access tokens remain strictly in-memory per clinic session and are never persisted in Firestore.
 */
object GoogleDriveOAuthHelper {
    private const val TAG = "GoogleDriveOAuth"
    private const val SCOPE_DRIVE_FILE = "https://www.googleapis.com/auth/drive.file"
    private const val SCOPE_USERINFO_EMAIL = "https://www.googleapis.com/auth/userinfo.email"

    private val driveScopes = listOf(
        Scope(SCOPE_DRIVE_FILE),
        Scope(SCOPE_USERINFO_EMAIL),
    )

    private val clinicAccessTokens = ConcurrentHashMap<String, String>()
    private val clinicAuthorizedEmails = ConcurrentHashMap<String, String>()

    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()

    fun getCachedAccessToken(clinicId: String): String? =
        clinicAccessTokens[clinicId]?.takeIf { it.isNotBlank() }

    fun clearClinicSession(clinicId: String) {
        clinicAccessTokens.remove(clinicId)
        clinicAuthorizedEmails.remove(clinicId)
    }

    suspend fun authorizeClinicDrive(
        activity: Activity,
        clinicId: String,
    ): DriveAuthOutcome {
        return try {
            val request = AuthorizationRequest.builder()
                .setRequestedScopes(driveScopes)
                .build()
            val result = Identity.getAuthorizationClient(activity).authorize(request).await()
            if (result.hasResolution()) {
                val pendingIntent = result.pendingIntent
                    ?: return DriveAuthOutcome.Failed("Google Drive authorization consent screen unavailable.")
                DriveAuthOutcome.ResolutionRequired(
                    IntentSenderRequest.Builder(pendingIntent.intentSender).build()
                )
            } else {
                val token = result.accessToken
                if (token.isNullOrBlank()) {
                    DriveAuthOutcome.Failed("Google did not return a Drive access token.")
                } else {
                    val email = fetchGoogleUserEmail(token).orEmpty()
                    clinicAccessTokens[clinicId] = token
                    if (email.isNotBlank()) clinicAuthorizedEmails[clinicId] = email
                    DriveAuthOutcome.Authorized(accessToken = token, email = email)
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "Drive authorization failed", e)
            DriveAuthOutcome.Failed(e.localizedMessage ?: "Google Drive authorization failed.")
        }
    }

    suspend fun handleResolutionResult(
        activity: Activity,
        resultCode: Int,
        data: Intent?,
        clinicId: String,
    ): DriveAuthOutcome {
        if (resultCode != Activity.RESULT_OK || data == null) {
            return DriveAuthOutcome.Failed("Google Drive authorization was cancelled.")
        }
        return try {
            val result = Identity.getAuthorizationClient(activity).getAuthorizationResultFromIntent(data)
            val token = result.accessToken
            if (token.isNullOrBlank()) {
                DriveAuthOutcome.Failed("No Google Drive access token received after consent.")
            } else {
                val email = fetchGoogleUserEmail(token).orEmpty()
                clinicAccessTokens[clinicId] = token
                if (email.isNotBlank()) clinicAuthorizedEmails[clinicId] = email
                DriveAuthOutcome.Authorized(accessToken = token, email = email)
            }
        } catch (e: Exception) {
            Log.e(TAG, "Drive consent handling failed", e)
            DriveAuthOutcome.Failed(e.localizedMessage ?: "Unable to complete Google Drive authorization.")
        }
    }

    suspend fun revokeClinicDriveToken(clinicId: String) = withContext(Dispatchers.IO) {
        val token = clinicAccessTokens.remove(clinicId)
        clinicAuthorizedEmails.remove(clinicId)
        if (!token.isNullOrBlank()) {
            runCatching {
                val req = Request.Builder()
                    .url("https://oauth2.googleapis.com/revoke?token=${java.net.URLEncoder.encode(token, "UTF-8")}")
                    .post("".toRequestBody(null))
                    .build()
                httpClient.newCall(req).execute().close()
            }.onFailure {
                Log.w(TAG, "Token revoke request failed (ignored cleanly)", it)
            }
        }
    }

    private suspend fun fetchGoogleUserEmail(accessToken: String): String? = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder()
                .url("https://www.googleapis.com/oauth2/v2/userinfo")
                .addHeader("Authorization", "Bearer $accessToken")
                .get()
                .build()
            httpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@runCatching null
                val body = resp.body?.string().orEmpty()
                JSONObject(body).optString("email", "").takeIf { it.isNotBlank() }
            }
        }.getOrNull()
    }
}
