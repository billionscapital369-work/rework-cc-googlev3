package com.example.domain

import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlin.math.ceil

data class LicensedSession(
    val active: Boolean,
    val status: String = "UNKNOWN",
    val licenseType: String? = null,
    val expiresAtMillis: Long? = null,
    val expiresAtHasTime: Boolean = true,
)

sealed interface LicenceVerificationOutcome {
    data class Active(val session: LicensedSession) : LicenceVerificationOutcome
    data class RefreshTokenRequired(val customToken: String) : LicenceVerificationOutcome
    data class Rejected(
        val status: String,
        val licenseType: String?,
        val expiresAtMillis: Long?,
        val expiresAtHasTime: Boolean,
        val message: String,
    ) : LicenceVerificationOutcome

    data class TemporaryFailure(val message: String) : LicenceVerificationOutcome
}

data class LicenceDisplayState(
    val badgeTitle: String,
    val typeLabel: String,
    val expiryDisplay: String?,
    val daysRemaining: Long?,
    val showExpiryReminder: Boolean,
    val isLifetime: Boolean,
)

object LicenseSessionEvaluator {
    fun parseLicenceExpiry(value: Any?): Long? {
        return when (value) {
            is Number -> value.toLong().let { if (it in 1L..9_999_999_999L) it * 1000L else it }.takeIf { it > 0L }
            is String -> {
                val trimmed = value.trim()
                if (trimmed.isEmpty()) return null
                val patterns = listOf(
                    "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
                    "yyyy-MM-dd'T'HH:mm:ssXXX",
                    "yyyy-MM-dd'T'HH:mm:ss.SSSX",
                    "yyyy-MM-dd'T'HH:mm:ssX",
                    "yyyy-MM-dd",
                )
                patterns.firstNotNullOfOrNull { pattern ->
                    runCatching {
                        SimpleDateFormat(pattern, Locale.US).apply {
                            isLenient = false
                            timeZone = if (pattern == "yyyy-MM-dd") TimeZone.getDefault() else TimeZone.getTimeZone("UTC")
                        }.parse(trimmed)?.time
                    }.getOrNull()
                }
            }
            is JSONObject -> {
                val seconds = value.optLong("seconds", value.optLong("_seconds", -1L))
                if (seconds > 0L) seconds * 1000L else null
            }
            else -> null
        }
    }

    fun formatLicenceDateTime(epochMillis: Long, timeZone: TimeZone = TimeZone.getDefault()): String =
        SimpleDateFormat("dd MMM yyyy, hh:mm a z", Locale.getDefault()).apply {
            this.timeZone = timeZone
        }.format(Date(epochMillis))

    fun formatLicenceDate(epochMillis: Long, timeZone: TimeZone = TimeZone.getDefault()): String =
        SimpleDateFormat("dd MMM yyyy", Locale.getDefault()).apply {
            this.timeZone = timeZone
        }.format(Date(epochMillis))

    fun daysRemaining(epochMillis: Long, nowMillis: Long = System.currentTimeMillis()): Long =
        ceil((epochMillis - nowMillis).coerceAtLeast(0L) / 86_400_000.0).toLong()

    fun buildDisplayState(
        session: LicensedSession?,
        nowMillis: Long = System.currentTimeMillis(),
        timeZone: TimeZone = TimeZone.getDefault(),
    ): LicenceDisplayState {
        if (session == null || !session.active) {
            val statusText = session?.status?.takeIf { it.isNotBlank() && it != "UNKNOWN" } ?: "UNVERIFIED"
            return LicenceDisplayState(
                badgeTitle = statusText,
                typeLabel = session?.licenseType?.takeIf { it.isNotBlank() } ?: "Not verified",
                expiryDisplay = session?.expiresAtMillis?.let {
                    if (session.expiresAtHasTime) formatLicenceDateTime(it, timeZone) else formatLicenceDate(it, timeZone)
                },
                daysRemaining = null,
                showExpiryReminder = false,
                isLifetime = false,
            )
        }

        val normalizedType = session.licenseType?.trim()?.uppercase(Locale.US).orEmpty()
        if (normalizedType == "LIFETIME") {
            return LicenceDisplayState(
                badgeTitle = "LIFETIME LICENCE",
                typeLabel = "Lifetime",
                expiryDisplay = null,
                daysRemaining = null,
                showExpiryReminder = false,
                isLifetime = true,
            )
        }

        val expiryMs = session.expiresAtMillis
        val expiryText = expiryMs?.let {
            if (session.expiresAtHasTime) formatLicenceDateTime(it, timeZone) else formatLicenceDate(it, timeZone)
        }
        val remaining = expiryMs?.let { daysRemaining(it, nowMillis) }
        return LicenceDisplayState(
            badgeTitle = if (normalizedType == "TRIAL" || normalizedType.isEmpty()) "TRIAL ACTIVE" else "$normalizedType ACTIVE",
            typeLabel = if (normalizedType == "TRIAL" || normalizedType.isEmpty()) "Trial" else normalizedType,
            expiryDisplay = expiryText,
            daysRemaining = remaining,
            showExpiryReminder = remaining != null && remaining in 0L..15L,
            isLifetime = false,
        )
    }

    fun evaluateSessionHttpResponse(
        httpStatus: Int,
        rawBody: String,
        nowMillis: Long = System.currentTimeMillis(),
        timeZone: TimeZone = TimeZone.getDefault(),
    ): LicenceVerificationOutcome {
        val json = runCatching { JSONObject(rawBody) }.getOrNull()

        if (httpStatus in 200..299) {
            if (json == null) {
                return LicenceVerificationOutcome.TemporaryFailure("Invalid response received from ClinicQueue licence service.")
            }
            val customToken = if (json.isNull("customToken")) {
                null
            } else {
                json.optString("customToken").takeIf { it.isNotBlank() && it != "null" }
            }
            if (customToken != null) {
                val segments = customToken.split('.')
                if (segments.size != 3 || segments.any { it.isBlank() }) {
                    return LicenceVerificationOutcome.TemporaryFailure("Clinic API returned an invalid Firebase session token.")
                }
                return LicenceVerificationOutcome.RefreshTokenRequired(customToken)
            }

            val licensed = json.optBoolean("licensed", false)
            val status = json.optString("status").trim().uppercase(Locale.US).ifBlank {
                if (licensed) "ACTIVE" else "INVALID"
            }
            val licenseType = if (json.isNull("licenseType")) {
                null
            } else {
                json.optString("licenseType").trim().uppercase(Locale.US).takeIf { it.isNotBlank() && it != "NULL" }
            }
            val expiryValue = if (json.isNull("expiresAt")) null else json.opt("expiresAt")
            val hasTime = expiryValue !is String || expiryValue.contains('T')
            val expiresAtMillis = if (licenseType == "LIFETIME") null else parseLicenceExpiry(expiryValue)

            if (!licensed || status != "ACTIVE") {
                return buildRejection(status, licenseType, expiresAtMillis, hasTime, timeZone)
            }
            if (licenseType == "TRIAL" && (expiresAtMillis == null || expiresAtMillis <= nowMillis)) {
                return buildRejection("EXPIRED", "TRIAL", expiresAtMillis, hasTime, timeZone)
            }

            return LicenceVerificationOutcome.Active(
                LicensedSession(
                    active = true,
                    status = "ACTIVE",
                    licenseType = licenseType,
                    expiresAtMillis = expiresAtMillis,
                    expiresAtHasTime = hasTime,
                )
            )
        }

        if (httpStatus == 401 || httpStatus == 403) {
            val errorCode = json?.optString("error").orEmpty().trim().uppercase(Locale.US)
            val rawStatus = json?.optString("status").orEmpty().trim().uppercase(Locale.US)
            val status = when {
                rawStatus.isNotBlank() && rawStatus != "NULL" -> rawStatus
                errorCode == "LICENSE_PAUSED" -> "PAUSED"
                errorCode == "LICENSE_EXPIRED" -> "EXPIRED"
                errorCode == "LICENSE_NOT_FOUND" -> "NOT_FOUND"
                errorCode == "WRONG_PROJECT" -> "WRONG_PROJECT"
                errorCode.isNotBlank() -> errorCode
                else -> "LICENSE_NOT_ACTIVE"
            }
            val licenseType = if (json != null && !json.isNull("licenseType")) {
                json.optString("licenseType").trim().uppercase(Locale.US).takeIf { it.isNotBlank() && it != "NULL" }
            } else {
                null
            }
            val expiryValue = if (json != null && !json.isNull("expiresAt")) json.opt("expiresAt") else null
            val hasTime = expiryValue !is String || expiryValue.contains('T')
            val expiresAtMillis = if (licenseType == "LIFETIME") null else parseLicenceExpiry(expiryValue)
            return buildRejection(status, licenseType, expiresAtMillis, hasTime, timeZone)
        }

        return LicenceVerificationOutcome.TemporaryFailure(
            "Unable to verify ClinicQueue licence right now (HTTP $httpStatus). Check your internet connection and retry."
        )
    }

    private fun buildRejection(
        status: String,
        licenseType: String?,
        expiresAtMillis: Long?,
        hasTime: Boolean,
        timeZone: TimeZone,
    ): LicenceVerificationOutcome.Rejected {
        val expiryText = expiresAtMillis?.let {
            if (hasTime) formatLicenceDateTime(it, timeZone) else formatLicenceDate(it, timeZone)
        }
        val message = when (status) {
            "PAUSED" -> "Your ClinicQueue licence is currently PAUSED. Contact your administrator to reactivate this clinic."
            "EXPIRED" -> buildString {
                append("Your ClinicQueue trial licence has EXPIRED")
                if (expiryText != null) append(" (expired on $expiryText)")
                append(". Please renew or upgrade to a Lifetime licence.")
            }
            "NOT_FOUND" -> "No ClinicQueue licence registration was found for this clinic Firebase project. Register the clinic in Master Licence Control."
            "WRONG_PROJECT" -> "This application is not authorised for the configured clinic Firebase Project ID."
            "UNAUTHENTICATED", "TOKEN_EXPIRED" -> "Your sign-in session expired. Please retry or sign in again."
            else -> "ClinicQueue licence is not active ($status). Contact the licence administrator."
        }
        return LicenceVerificationOutcome.Rejected(
            status = status,
            licenseType = licenseType,
            expiresAtMillis = expiresAtMillis,
            expiresAtHasTime = hasTime,
            message = message,
        )
    }
}
