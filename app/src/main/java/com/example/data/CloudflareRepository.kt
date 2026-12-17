package com.example.data

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.example.domain.LicenceVerificationOutcome
import com.example.domain.LicenseSessionEvaluator
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

interface CloudflareTokenStore {
    fun get(key: String): String?
    fun put(key: String, value: String?)
    fun clear()
}

fun interface CloudflareHttpTransport {
    fun execute(
        fullUrl: String,
        method: String,
        headers: Map<String, String>,
        bodyJson: String?
    ): Pair<Int, String>
}

/**
 * Hardware-backed Android Keystore (AES-256-GCM) token store.
 * Fails closed on keystore corruption or invalidation by clearing stored tokens
 * rather than ever falling back to plaintext SharedPreferences.
 */
class KeystoreEncryptedTokenStore(context: Context) : CloudflareTokenStore {
    private val prefs: SharedPreferences =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun getOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = keyStore.getKey(KEY_ALIAS, null)
        if (existing is SecretKey) return existing

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    override fun get(key: String): String? {
        val encoded = prefs.getString(key, null) ?: return null
        return try {
            val combined = Base64.decode(encoded, Base64.NO_WRAP)
            if (combined.size <= GCM_IV_LENGTH) {
                clear()
                return null
            }
            val iv = combined.copyOfRange(0, GCM_IV_LENGTH)
            val ciphertext = combined.copyOfRange(GCM_IV_LENGTH, combined.size)
            val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
            String(cipher.doFinal(ciphertext), Charsets.UTF_8)
        } catch (_: GeneralSecurityException) {
            clear()
            null
        } catch (_: IllegalArgumentException) {
            clear()
            null
        }
    }

    override fun put(key: String, value: String?) {
        if (value == null) {
            prefs.edit().remove(key).apply()
            return
        }
        try {
            val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
            val iv = cipher.iv
            val ciphertext = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
            val combined = ByteArray(iv.size + ciphertext.size)
            System.arraycopy(iv, 0, combined, 0, iv.size)
            System.arraycopy(ciphertext, 0, combined, iv.size, ciphertext.size)
            val encoded = Base64.encodeToString(combined, Base64.NO_WRAP)
            prefs.edit().putString(key, encoded).apply()
        } catch (ex: GeneralSecurityException) {
            clear()
            throw IllegalStateException("KEYSTORE_ENCRYPTION_FAILED", ex)
        }
    }

    override fun clear() {
        prefs.edit().clear().apply()
    }

    companion object {
        private const val PREFS_NAME = "clinicqueue_cf_auth_enc"
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "clinicqueue_cf_auth_aes_key"
        private const val AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding"
        private const val GCM_IV_LENGTH = 12
        private const val GCM_TAG_BITS = 128
    }
}

/**
 * CloudflareRepository — Android Client Adapter for ClinicQueue Cloudflare Backend
 *
 * Disabled by default ([BackendModeConfig.CLOUDFLARE_ENABLED_DEFAULT] == false).
 * Implements:
 *   - Encrypted Keystore-backed session storage (zero plaintext token storage)
 *   - Mutex-synchronized single-flight refresh rotation (prevents concurrent reuse detection)
 *   - Full REST API parity with Cloudflare Worker (auth, licence verification, clinics, doctors,
 *     receptionists, availability plans, online/walk-in bookings, consultation controls, payments,
 *     outreach/voice alerts, patient directory restore, daily close)
 *   - Strict fail-closed semantics (never silently falls back to unencrypted prefs or mock data)
 */
class CloudflareRepository(
    context: Context,
    baseUrl: String = "",
    wsBaseUrl: String = "",
    private val backendMode: BackendMode = BackendModeConfig.activeMode(),
    private val tokenStore: CloudflareTokenStore = KeystoreEncryptedTokenStore(context.applicationContext),
    private val transport: CloudflareHttpTransport = DefaultHttpUrlConnectionTransport
) {

    private val cleanBaseUrl = baseUrl.trim().trimEnd('/')
    private val cleanWsBaseUrl = wsBaseUrl.trim().trimEnd('/')
    private val refreshMutex = Mutex()

    var accessToken: String?
        get() = tokenStore.get(KEY_ACCESS_TOKEN)
        private set(value) = tokenStore.put(KEY_ACCESS_TOKEN, value)

    var refreshToken: String?
        get() = tokenStore.get(KEY_REFRESH_TOKEN)
        private set(value) = tokenStore.put(KEY_REFRESH_TOKEN, value)

    var currentUserUid: String?
        get() = tokenStore.get(KEY_USER_UID)
        private set(value) = tokenStore.put(KEY_USER_UID, value)

    var currentUserEmail: String?
        get() = tokenStore.get(KEY_USER_EMAIL)
        private set(value) = tokenStore.put(KEY_USER_EMAIL, value)

    var currentUserRole: String?
        get() = tokenStore.get(KEY_USER_ROLE)
        private set(value) = tokenStore.put(KEY_USER_ROLE, value)

    var currentClinicId: String?
        get() = tokenStore.get(KEY_USER_CLINIC_ID)
        private set(value) = tokenStore.put(KEY_USER_CLINIC_ID, value)

    var tokenExpiresAtMs: Long
        get() = tokenStore.get(KEY_TOKEN_EXPIRES_AT)?.toLongOrNull() ?: 0L
        private set(value) = tokenStore.put(KEY_TOKEN_EXPIRES_AT, value.toString())

    fun hasStoredSession(): Boolean =
        !accessToken.isNullOrBlank() && !currentUserUid.isNullOrBlank()

    fun clearSession() {
        tokenStore.clear()
    }

    private fun requireCloudflareReady() {
        if (backendMode != BackendMode.CLOUDFLARE) {
            throw IllegalStateException("CLOUDFLARE_MODE_DISABLED")
        }
        if (cleanBaseUrl.isEmpty() || !cleanBaseUrl.startsWith("https://")) {
            throw IllegalStateException("CLOUDFLARE_API_URL_NOT_CONFIGURED")
        }
    }

    private suspend fun executeHttpRequest(
        endpoint: String,
        method: String = "GET",
        bodyJson: JSONObject? = null,
        requireAuth: Boolean = true
    ): JSONObject = withContext(Dispatchers.IO) {
        requireCloudflareReady()
        val cleanEndpoint = if (endpoint.startsWith("/")) endpoint else "/$endpoint"
        val fullUrl = "$cleanBaseUrl$cleanEndpoint"
        val sentAccessToken = accessToken

        val headers = linkedMapOf(
            "Content-Type" to "application/json; charset=utf-8",
            "Accept" to "application/json"
        )
        if (!sentAccessToken.isNullOrBlank()) {
            headers["Authorization"] = "Bearer $sentAccessToken"
        } else if (requireAuth) {
            throw IllegalStateException("UNAUTHENTICATED")
        }

        val (responseCode, responseText) = transport.execute(fullUrl, method, headers, bodyJson?.toString())
        if (responseCode == 401 && requireAuth && !refreshToken.isNullOrBlank() && !cleanEndpoint.startsWith("/v1/auth/refresh")) {
            val refreshed = refreshTokensInternal(sentAccessToken)
            if (refreshed) {
                return@withContext executeHttpRequest(endpoint, method, bodyJson, requireAuth)
            } else {
                clearSession()
                throw IllegalStateException("UNAUTHENTICATED")
            }
        }

        val json = try {
            JSONObject(responseText)
        } catch (_: Exception) {
            JSONObject().apply { put("raw", responseText) }
        }

        if (responseCode !in 200..299) {
            val errorMsg = json.optString("error", "HTTP_ERROR_$responseCode")
            throw IllegalStateException(errorMsg)
        }

        json
    }

    internal suspend fun refreshTokensInternal(failedAccessToken: String? = accessToken): Boolean = refreshMutex.withLock {
        val latestAccess = accessToken
        if (!latestAccess.isNullOrBlank() && failedAccessToken != null && latestAccess != failedAccessToken) {
            return@withLock true
        }
        val currentRefresh = refreshToken ?: return@withLock false
        return@withLock withContext(Dispatchers.IO) {
            try {
                requireCloudflareReady()
                val body = JSONObject().apply { put("refreshToken", currentRefresh) }
                val headers = mapOf(
                    "Content-Type" to "application/json; charset=utf-8",
                    "Accept" to "application/json"
                )
                val (code, text) = transport.execute("$cleanBaseUrl/v1/auth/refresh", "POST", headers, body.toString())
                if (code !in 200..299) return@withContext false
                val res = JSONObject(text)
                val newAccess = res.optString("accessToken")
                val newRefresh = res.optString("refreshToken", currentRefresh)
                if (newAccess.isNotEmpty()) {
                    accessToken = newAccess
                    refreshToken = newRefresh
                    val expiresInSec = res.optLong("expiresIn", 900L)
                    tokenExpiresAtMs = System.currentTimeMillis() + expiresInSec * 1000L
                    true
                } else {
                    false
                }
            } catch (_: Exception) {
                false
            }
        }
    }

    // -------------------------------------------------------------------------
    // 1. Authentication, Account Recovery & Master Licence Verification
    // -------------------------------------------------------------------------
    suspend fun register(email: String, password: String): JSONObject {
        val body = JSONObject().apply {
            put("email", email.trim())
            put("password", password)
            put("role", "PATIENT")
        }
        return executeHttpRequest("/v1/auth/register", "POST", body, requireAuth = false)
    }

    suspend fun login(email: String, password: String): JSONObject {
        val body = JSONObject().apply {
            put("email", email.trim())
            put("password", password)
        }
        val res = executeHttpRequest("/v1/auth/login", "POST", body, requireAuth = false)
        val parsedAccess = res.optString("accessToken")
        val parsedRefresh = res.optString("refreshToken")
        if (parsedAccess.isBlank() || parsedRefresh.isBlank()) {
            throw IllegalStateException("INVALID_AUTH_RESPONSE")
        }

        val userObj = res.optJSONObject("user")
        val uid = userObj?.optString("uid")?.takeIf { it.isNotBlank() } ?: res.optString("uid")
        val resolvedEmail = userObj?.optString("email")?.takeIf { it.isNotBlank() } ?: email.trim()
        val role = userObj?.optString("role")?.takeIf { it.isNotBlank() } ?: res.optString("role")
        val clinicId = userObj?.optString("clinicId")?.takeIf { it.isNotBlank() }
        val expiresInSec = res.optLong("expiresIn", 900L)

        accessToken = parsedAccess
        refreshToken = parsedRefresh
        currentUserUid = uid.takeIf { it.isNotBlank() }
        currentUserEmail = resolvedEmail.takeIf { it.isNotBlank() }
        currentUserRole = role.takeIf { it.isNotBlank() }
        currentClinicId = clinicId
        tokenExpiresAtMs = System.currentTimeMillis() + expiresInSec * 1000L
        return res
    }

    suspend fun requestPasswordReset(email: String): JSONObject {
        val body = JSONObject().apply { put("email", email.trim()) }
        return executeHttpRequest("/v1/auth/request-reset", "POST", body, requireAuth = false)
    }

    suspend fun resetPassword(token: String, newPassword: String): JSONObject {
        val body = JSONObject().apply {
            put("token", token.trim())
            put("newPassword", newPassword)
        }
        return executeHttpRequest("/v1/auth/reset-password", "POST", body, requireAuth = false)
    }

    suspend fun claimAccount(claimToken: String, newPassword: String? = null): JSONObject {
        val body = JSONObject().apply {
            put("token", claimToken.trim())
            if (!newPassword.isNullOrBlank()) put("password", newPassword)
        }
        val res = executeHttpRequest("/v1/auth/claim-link", "POST", body, requireAuth = false)
        val parsedAccess = res.optString("accessToken")
        val parsedRefresh = res.optString("refreshToken")
        val userObj = res.optJSONObject("user")
        if (parsedAccess.isNotBlank() && parsedRefresh.isNotBlank() && userObj != null) {
            accessToken = parsedAccess
            refreshToken = parsedRefresh
            currentUserUid = userObj.optString("uid").takeIf { it.isNotBlank() }
            currentUserEmail = userObj.optString("email").takeIf { it.isNotBlank() }
            currentUserRole = userObj.optString("role").takeIf { it.isNotBlank() }
            currentClinicId = userObj.optString("clinicId").takeIf { it.isNotBlank() }
            tokenExpiresAtMs = System.currentTimeMillis() + res.optLong("expiresIn", 900L) * 1000L
        }
        return res
    }

    suspend fun acceptStaffInvitation(inviteToken: String): JSONObject {
        val body = JSONObject().apply { put("inviteToken", inviteToken.trim()) }
        return executeHttpRequest("/v1/auth/invitations/accept", "POST", body, requireAuth = true)
    }

    suspend fun restoreSession(): Boolean {
        if (accessToken.isNullOrBlank() && refreshToken.isNullOrBlank()) return false
        return try {
            val me = getCurrentUser()
            val userObj = me.optJSONObject("user") ?: return false
            val uid = userObj.optString("uid")
            if (uid.isBlank()) return false
            currentUserUid = uid
            userObj.optString("email").takeIf { it.isNotBlank() }?.let { currentUserEmail = it }
            userObj.optString("role").takeIf { it.isNotBlank() }?.let { currentUserRole = it }
            userObj.optString("clinicId").takeIf { it.isNotBlank() }?.let { currentClinicId = it }
            true
        } catch (_: Exception) {
            false
        }
    }

    suspend fun verifyLicenceStatus(): LicenceVerificationOutcome = withContext(Dispatchers.IO) {
        try {
            requireCloudflareReady()
            val headers = mapOf("Accept" to "application/json")
            val (status, body) = transport.execute("$cleanBaseUrl/v1/licence/status", "GET", headers, null)
            LicenseSessionEvaluator.evaluateSessionHttpResponse(status, body)
        } catch (_: IOException) {
            LicenceVerificationOutcome.TemporaryFailure(
                "Cannot reach ClinicQueue licence service. Check your internet connection and retry."
            )
        } catch (ex: Exception) {
            LicenceVerificationOutcome.TemporaryFailure(
                ex.message ?: "ClinicQueue licence verification could not complete. Please retry."
            )
        }
    }

    suspend fun logout() {
        try {
            val currentRefresh = refreshToken
            if (!currentRefresh.isNullOrBlank()) {
                val body = JSONObject().apply { put("refreshToken", currentRefresh) }
                executeHttpRequest("/v1/auth/logout", "POST", body, requireAuth = true)
            }
        } finally {
            clearSession()
        }
    }

    suspend fun getCurrentUser(): JSONObject {
        return executeHttpRequest("/v1/auth/me", "GET", requireAuth = true)
    }

    fun getWebSocketEndpoint(clinicId: String, doctorId: String, operatingDate: String): String {
        requireCloudflareReady()
        val wsRoot = if (cleanWsBaseUrl.isNotEmpty()) {
            cleanWsBaseUrl
        } else {
            cleanBaseUrl.replaceFirst("https://", "wss://")
        }
        return "$wsRoot/v1/queue/ws?clinicId=${URLEncoder.encode(clinicId, "UTF-8")}&doctorId=${URLEncoder.encode(doctorId, "UTF-8")}&operatingDate=${URLEncoder.encode(dateKeySanitized(operatingDate), "UTF-8")}"
    }

    // -------------------------------------------------------------------------
    // 2. Clinics, Full Clinic State, Doctors & Staff Directory
    // -------------------------------------------------------------------------
    suspend fun listClinics(): JSONArray {
        val res = executeHttpRequest("/v1/clinics", "GET", requireAuth = false)
        return res.optJSONArray("clinics") ?: JSONArray()
    }

    suspend fun getClinic(clinicId: String): JSONObject {
        val encoded = URLEncoder.encode(clinicId, "UTF-8")
        val res = executeHttpRequest("/v1/clinics/$encoded", "GET", requireAuth = false)
        return res.optJSONObject("clinic") ?: JSONObject()
    }

    suspend fun createClinic(payload: JSONObject): JSONObject {
        return executeHttpRequest("/v1/clinics", "POST", payload, requireAuth = true)
    }

    suspend fun updateClinic(clinicId: String, payload: JSONObject): JSONObject {
        val encoded = URLEncoder.encode(clinicId, "UTF-8")
        return executeHttpRequest("/v1/clinics/$encoded", "PATCH", payload, requireAuth = true)
    }

    suspend fun getClinicState(clinicId: String, operatingDate: String): JSONObject {
        val encoded = URLEncoder.encode(clinicId, "UTF-8")
        val cleanDate = dateKeySanitized(operatingDate)
        val suffix = if (cleanDate.isNotBlank()) "?operatingDate=${URLEncoder.encode(cleanDate, "UTF-8")}" else ""
        return executeHttpRequest("/v1/clinics/$encoded/state$suffix", "GET", requireAuth = false)
    }

    suspend fun getDoctors(clinicId: String): JSONArray {
        val encoded = URLEncoder.encode(clinicId, "UTF-8")
        val res = executeHttpRequest("/v1/clinics/$encoded/doctors", "GET", requireAuth = false)
        return res.optJSONArray("doctors") ?: JSONArray()
    }

    suspend fun saveDoctor(clinicId: String, payload: JSONObject): JSONObject {
        val encoded = URLEncoder.encode(clinicId, "UTF-8")
        return executeHttpRequest("/v1/clinics/$encoded/doctors", "POST", payload, requireAuth = true)
    }

    suspend fun setDoctorActive(clinicId: String, doctorId: String, active: Boolean): JSONObject {
        val encC = URLEncoder.encode(clinicId, "UTF-8")
        val encD = URLEncoder.encode(doctorId, "UTF-8")
        val body = JSONObject().put("active", active)
        return executeHttpRequest("/v1/clinics/$encC/doctors/$encD/active", "PATCH", body, requireAuth = true)
    }

    suspend fun removeDoctor(clinicId: String, doctorId: String): JSONObject {
        val encC = URLEncoder.encode(clinicId, "UTF-8")
        val encD = URLEncoder.encode(doctorId, "UTF-8")
        return executeHttpRequest("/v1/clinics/$encC/doctors/$encD", "DELETE", null, requireAuth = true)
    }

    suspend fun updateDoctorLocation(clinicId: String, doctorId: String, locationStatus: String): JSONObject {
        val encC = URLEncoder.encode(clinicId, "UTF-8")
        val encD = URLEncoder.encode(doctorId, "UTF-8")
        val body = JSONObject().put("locationStatus", locationStatus)
        return executeHttpRequest("/v1/clinics/$encC/doctors/$encD/location", "PATCH", body, requireAuth = true)
    }

    suspend fun saveDoctorAvailability(clinicId: String, doctorId: String, payload: JSONObject): JSONObject {
        val encC = URLEncoder.encode(clinicId, "UTF-8")
        val encD = URLEncoder.encode(doctorId, "UTF-8")
        return executeHttpRequest("/v1/clinics/$encC/doctors/$encD/availability", "PUT", payload, requireAuth = true)
    }

    suspend fun resetDoctorAvailability(clinicId: String, doctorId: String, dateKeys: List<String>): JSONObject {
        val encC = URLEncoder.encode(clinicId, "UTF-8")
        val encD = URLEncoder.encode(doctorId, "UTF-8")
        val body = JSONObject().put("dateKeys", JSONArray(dateKeys))
        return executeHttpRequest("/v1/clinics/$encC/doctors/$encD/availability", "DELETE", body, requireAuth = true)
    }

    suspend fun saveClinicAvailability(clinicId: String, payload: JSONObject): JSONObject {
        val encC = URLEncoder.encode(clinicId, "UTF-8")
        return executeHttpRequest("/v1/clinics/$encC/availability", "PUT", payload, requireAuth = true)
    }

    suspend fun resetClinicAvailability(clinicId: String, dateKeys: List<String>): JSONObject {
        val encC = URLEncoder.encode(clinicId, "UTF-8")
        val body = JSONObject().put("dateKeys", JSONArray(dateKeys))
        return executeHttpRequest("/v1/clinics/$encC/availability", "DELETE", body, requireAuth = true)
    }

    suspend fun saveReceptionist(clinicId: String, payload: JSONObject): JSONObject {
        val encC = URLEncoder.encode(clinicId, "UTF-8")
        return executeHttpRequest("/v1/clinics/$encC/receptionists", "POST", payload, requireAuth = true)
    }

    suspend fun setReceptionistActive(clinicId: String, recId: String, active: Boolean): JSONObject {
        val encC = URLEncoder.encode(clinicId, "UTF-8")
        val encR = URLEncoder.encode(recId, "UTF-8")
        val body = JSONObject().put("active", active)
        return executeHttpRequest("/v1/clinics/$encC/receptionists/$encR/active", "PATCH", body, requireAuth = true)
    }

    suspend fun getAvailability(clinicId: String, doctorId: String, dateKey: String): JSONObject {
        val encC = URLEncoder.encode(clinicId, "UTF-8")
        val encD = URLEncoder.encode(doctorId, "UTF-8")
        val encDate = URLEncoder.encode(dateKeySanitized(dateKey), "UTF-8")
        val res = executeHttpRequest("/v1/clinics/$encC/doctors/$encD/availability/$encDate", "GET", requireAuth = false)
        return res.optJSONObject("availability") ?: JSONObject()
    }

    // -------------------------------------------------------------------------
    // 3. Bookings, Queue Controls & Payments
    // -------------------------------------------------------------------------
    suspend fun getMyAppointments(): JSONArray {
        val res = executeHttpRequest("/v1/appointments/mine", "GET", requireAuth = true)
        return res.optJSONArray("appointments") ?: JSONArray()
    }

    suspend fun bookOnline(bookingPayload: JSONObject): JSONObject {
        val res = executeHttpRequest("/v1/bookings/online", "POST", bookingPayload, requireAuth = true)
        return res.optJSONObject("booking") ?: res
    }

    suspend fun bookWalkIn(bookingPayload: JSONObject): JSONObject {
        val res = executeHttpRequest("/v1/bookings/walk-in", "POST", bookingPayload, requireAuth = true)
        return res.optJSONObject("booking") ?: res
    }

    suspend fun reassignAppointment(reassignPayload: JSONObject): JSONObject {
        val res = executeHttpRequest("/v1/appointments/reassign", "POST", reassignPayload, requireAuth = true)
        return res.optJSONObject("reassignment") ?: res
    }

    suspend fun startConsultation(payload: JSONObject): JSONObject {
        return executeHttpRequest("/v1/queue/start-consultation", "POST", payload, requireAuth = true)
    }

    suspend fun completeConsultation(payload: JSONObject): JSONObject {
        return executeHttpRequest("/v1/queue/complete-consultation", "POST", payload, requireAuth = true)
    }

    suspend fun updateSessionState(payload: JSONObject): JSONObject {
        return executeHttpRequest("/v1/queue/session-state", "POST", payload, requireAuth = true)
    }

    suspend fun markAbsent(payload: JSONObject): JSONObject {
        return executeHttpRequest("/v1/queue/mark-absent", "POST", payload, requireAuth = true)
    }

    suspend fun markAbsentReturned(payload: JSONObject): JSONObject {
        return executeHttpRequest("/v1/queue/mark-absent-returned", "POST", payload, requireAuth = true)
    }

    suspend fun toggleEmergency(payload: JSONObject): JSONObject {
        return executeHttpRequest("/v1/queue/toggle-emergency", "POST", payload, requireAuth = true)
    }

    suspend fun verifyPayment(payload: JSONObject): JSONObject {
        return executeHttpRequest("/v1/appointments/verify-payment", "POST", payload, requireAuth = true)
    }

    suspend fun markUpiInitiated(clinicId: String, appointmentId: String): JSONObject {
        val body = JSONObject().put("clinicId", clinicId).put("appointmentId", appointmentId)
        return executeHttpRequest("/v1/appointments/mark-upi-initiated", "POST", body, requireAuth = true)
    }

    suspend fun cancelAppointment(clinicId: String, appointmentId: String, reason: String = ""): JSONObject {
        val body = JSONObject()
            .put("clinicId", clinicId)
            .put("appointmentId", appointmentId)
            .put("reason", reason)
        return executeHttpRequest("/v1/appointments/cancel", "POST", body, requireAuth = true)
    }

    suspend fun callNextPatient(clinicId: String, doctorId: String, operatingDate: String): JSONObject {
        val body = JSONObject().apply {
            put("clinicId", clinicId)
            put("doctorId", doctorId)
            put("operatingDate", operatingDate)
        }
        val res = executeHttpRequest("/v1/queue/call-next", "POST", body, requireAuth = true)
        return res.optJSONObject("called") ?: res
    }

    suspend fun getLiveQueueSnapshot(clinicId: String, doctorId: String, operatingDate: String): JSONObject {
        val encC = URLEncoder.encode(clinicId, "UTF-8")
        val encD = URLEncoder.encode(doctorId, "UTF-8")
        val encDate = URLEncoder.encode(dateKeySanitized(operatingDate), "UTF-8")
        val endpoint = "/v1/queue/live?clinicId=$encC&doctorId=$encD&operatingDate=$encDate"
        val res = executeHttpRequest(endpoint, "GET", requireAuth = false)
        return res.optJSONObject("snapshot") ?: JSONObject()
    }

    // -------------------------------------------------------------------------
    // 4. Outreach, Patient Restore, Daily Close & Reports
    // -------------------------------------------------------------------------
    suspend fun restorePatients(clinicId: String, patients: JSONArray): JSONObject {
        val encC = URLEncoder.encode(clinicId, "UTF-8")
        val body = JSONObject().put("patients", patients)
        return executeHttpRequest("/v1/clinics/$encC/patients/restore", "POST", body, requireAuth = true)
    }

    suspend fun sendCampaign(clinicId: String, payload: JSONObject): JSONObject {
        val encC = URLEncoder.encode(clinicId, "UTF-8")
        return executeHttpRequest("/v1/clinics/$encC/campaigns", "POST", payload, requireAuth = true)
    }

    suspend fun dispatchVoiceAlerts(clinicId: String, payload: JSONObject): JSONObject {
        val encC = URLEncoder.encode(clinicId, "UTF-8")
        return executeHttpRequest("/v1/clinics/$encC/voice-alerts", "POST", payload, requireAuth = true)
    }

    suspend fun closeDailyRegister(clinicId: String, operatingDate: String): JSONObject {
        val body = JSONObject().apply {
            put("clinicId", clinicId)
            put("operatingDate", operatingDate)
        }
        return executeHttpRequest("/v1/daily-close", "POST", body, requireAuth = true)
    }

    suspend fun getDailyReport(clinicId: String, operatingDate: String): JSONObject {
        val encC = URLEncoder.encode(clinicId, "UTF-8")
        val encDate = URLEncoder.encode(dateKeySanitized(operatingDate), "UTF-8")
        val endpoint = "/v1/reports/daily?clinicId=$encC&operatingDate=$encDate"
        val res = executeHttpRequest(endpoint, "GET", requireAuth = true)
        return res.optJSONObject("report") ?: JSONObject()
    }

    private fun dateKeySanitized(dateKey: String): String =
        if (dateKey.matches(Regex("""^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$"""))) dateKey else ""

    companion object {
        private const val KEY_ACCESS_TOKEN = "access_token"
        private const val KEY_REFRESH_TOKEN = "refresh_token"
        private const val KEY_USER_UID = "user_uid"
        private const val KEY_USER_EMAIL = "user_email"
        private const val KEY_USER_ROLE = "user_role"
        private const val KEY_USER_CLINIC_ID = "user_clinic_id"
        private const val KEY_TOKEN_EXPIRES_AT = "token_expires_at"

        private val DefaultHttpUrlConnectionTransport = CloudflareHttpTransport { fullUrl, method, headers, bodyJson ->
            val connection = (URL(fullUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = 10000
                readTimeout = 15000
                headers.forEach { (k, v) -> setRequestProperty(k, v) }
            }
            if (bodyJson != null && method in setOf("POST", "PUT", "PATCH", "DELETE")) {
                connection.doOutput = true
                OutputStreamWriter(connection.outputStream, "UTF-8").use { writer ->
                    writer.write(bodyJson)
                    writer.flush()
                }
            }
            val code = connection.responseCode
            val stream = if (code in 200..299) {
                connection.inputStream
            } else {
                connection.errorStream ?: connection.inputStream
            }
            val text = if (stream != null) {
                BufferedReader(InputStreamReader(stream, "UTF-8")).use { it.readText() }
            } else {
                "{}"
            }
            code to text
        }
    }
}
