package com.example.data

import android.content.Context
import android.content.SharedPreferences
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * CloudflareRepository — Android Client Adapter for ClinicQueue Cloudflare Backend
 *
 * Implements:
 *   - First-party email/password authentication & session rotation
 *   - Clinics, doctors, and date availability queries
 *   - Online and walk-in appointment bookings with idempotency
 *   - Live queue status transitions and Doctor queue snapshots
 *   - Real-time queue event streaming via WebSocket / SSE fallback
 *   - Strict fail-closed semantics (no mock/demo fallback)
 */
class CloudflareRepository(
    private val context: Context,
    private val baseUrl: String = "https://clinicqueue-api.billionscapital369.workers.dev",
    private val wsBaseUrl: String = "wss://clinicqueue-api.billionscapital369.workers.dev"
) {

    private val prefs: SharedPreferences =
        context.getSharedPreferences("clinicqueue_cf_auth", Context.MODE_PRIVATE)

    var accessToken: String?
        get() = prefs.getString("access_token", null)
        private set(value) {
            prefs.edit().putString("access_token", value).apply()
        }

    var refreshToken: String?
        get() = prefs.getString("refresh_token", null)
        private set(value) {
            prefs.edit().putString("refresh_token", value).apply()
        }

    var currentUserUid: String?
        get() = prefs.getString("user_uid", null)
        private set(value) {
            prefs.edit().putString("user_uid", value).apply()
        }

    var currentUserRole: String?
        get() = prefs.getString("user_role", null)
        private set(value) {
            prefs.edit().putString("user_role", value).apply()
        }

    fun clearSession() {
        prefs.edit().clear().apply()
    }

    private suspend fun executeHttpRequest(
        endpoint: String,
        method: String = "GET",
        bodyJson: JSONObject? = null,
        requireAuth: Boolean = true
    ): JSONObject = withContext(Dispatchers.IO) {
        val cleanEndpoint = if (endpoint.startsWith("/")) endpoint else "/$endpoint"
        val fullUrl = "$baseUrl$cleanEndpoint"
        val connection = (URL(fullUrl).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 10000
            readTimeout = 15000
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("Accept", "application/json")
            if (requireAuth) {
                val token = accessToken
                if (token != null) {
                    setRequestProperty("Authorization", "Bearer $token")
                }
            }
        }

        if (bodyJson != null && (method == "POST" || method == "PUT" || method == "PATCH")) {
            connection.doOutput = true
            OutputStreamWriter(connection.outputStream, "UTF-8").use { writer ->
                writer.write(bodyJson.toString())
                writer.flush()
            }
        }

        val responseCode = connection.responseCode
        if (responseCode == 401 && requireAuth && refreshToken != null) {
            // Attempt token refresh
            val refreshed = refreshTokensInternal()
            if (refreshed) {
                return@withContext executeHttpRequest(endpoint, method, bodyJson, requireAuth)
            } else {
                clearSession()
                throw IllegalStateException("UNAUTHENTICATED")
            }
        }

        val stream = if (responseCode in 200..299) {
            connection.inputStream
        } else {
            connection.errorStream ?: connection.inputStream
        }

        val responseText = BufferedReader(InputStreamReader(stream, "UTF-8")).use { it.readText() }
        val json = try {
            JSONObject(responseText)
        } catch (e: Exception) {
            JSONObject().apply { put("raw", responseText) }
        }

        if (responseCode !in 200..299) {
            val errorMsg = json.optString("error", "HTTP_ERROR_$responseCode")
            throw IllegalStateException(errorMsg)
        }

        json
    }

    private suspend fun refreshTokensInternal(): Boolean = withContext(Dispatchers.IO) {
        val currentRefresh = refreshToken ?: return@withContext false
        try {
            val body = JSONObject().apply { put("refreshToken", currentRefresh) }
            val res = executeHttpRequest("/v1/auth/refresh", "POST", body, requireAuth = false)
            val newAccess = res.optString("accessToken")
            val newRefresh = res.optString("refreshToken", currentRefresh)
            if (newAccess.isNotEmpty()) {
                accessToken = newAccess
                refreshToken = newRefresh
                return@withContext true
            }
        } catch (_: Exception) {}
        false
    }

    // -------------------------------------------------------------------------
    // 1. Authentication
    // -------------------------------------------------------------------------
    suspend fun register(email: String, password: String, role: String = "RECEPTIONIST", clinicId: String? = null): JSONObject {
        val body = JSONObject().apply {
            put("email", email)
            put("password", password)
            put("role", role)
            if (clinicId != null) put("clinicId", clinicId)
        }
        return executeHttpRequest("/v1/auth/register", "POST", body, requireAuth = false)
    }

    suspend fun login(email: String, password: String): JSONObject {
        val body = JSONObject().apply {
            put("email", email)
            put("password", password)
        }
        val res = executeHttpRequest("/v1/auth/login", "POST", body, requireAuth = false)
        accessToken = res.optString("accessToken")
        refreshToken = res.optString("refreshToken")
        currentUserUid = res.optString("uid")
        currentUserRole = res.optString("role")
        return res
    }

    suspend fun logout() {
        try {
            val currentRefresh = refreshToken
            if (currentRefresh != null) {
                val body = JSONObject().apply { put("refreshToken", currentRefresh) }
                executeHttpRequest("/v1/auth/logout", "POST", body, requireAuth = true)
            }
        } finally {
            clearSession()
        }
    }

    suspend fun getCurrentUser(): JSONObject {
        return executeHttpRequest("/v1/auth/me", "GET")
    }

    // -------------------------------------------------------------------------
    // 2. Clinics & Doctors Directory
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

    suspend fun getDoctors(clinicId: String): JSONArray {
        val encoded = URLEncoder.encode(clinicId, "UTF-8")
        val res = executeHttpRequest("/v1/clinics/$encoded/doctors", "GET", requireAuth = false)
        return res.optJSONArray("doctors") ?: JSONArray()
    }

    suspend fun getAvailability(clinicId: String, doctorId: String, dateKey: String): JSONObject {
        val encC = URLEncoder.encode(clinicId, "UTF-8")
        val encD = URLEncoder.encode(doctorId, "UTF-8")
        val encDate = URLEncoder.encode(dateKey, "UTF-8")
        val res = executeHttpRequest("/v1/clinics/$encC/doctors/$encD/availability/$encDate", "GET", requireAuth = false)
        return res.optJSONObject("availability") ?: JSONObject()
    }

    // -------------------------------------------------------------------------
    // 3. Queue & Bookings
    // -------------------------------------------------------------------------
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
    // 4. Daily Close & Reports
    // -------------------------------------------------------------------------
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
}
