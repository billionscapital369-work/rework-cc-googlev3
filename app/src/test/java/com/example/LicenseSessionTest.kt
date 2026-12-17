package com.example

import com.example.domain.LicenceVerificationOutcome
import com.example.domain.LicenseSessionEvaluator
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.TimeZone

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LicenseSessionTest {

    private val utc = TimeZone.getTimeZone("UTC")
    private val baseNowMs = 1_780_000_000_000L // fixed deterministic epoch ms

    @Test
    fun activeTrial_returnsActiveOutcome_andTrialDisplayWithReminderInside15Days() {
        val tenDaysLaterMs = baseNowMs + 10L * 86_400_000L
        val isoTenDays = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US).apply {
            timeZone = utc
        }.format(java.util.Date(tenDaysLaterMs))

        val outcome = LicenseSessionEvaluator.evaluateSessionHttpResponse(
            httpStatus = 200,
            rawBody = """{"licensed":true,"status":"ACTIVE","licenseType":"TRIAL","expiresAt":"$isoTenDays"}""",
            nowMillis = baseNowMs,
            timeZone = utc,
        )

        assertTrue(outcome is LicenceVerificationOutcome.Active)
        val session = (outcome as LicenceVerificationOutcome.Active).session
        assertTrue(session.active)
        assertEquals("TRIAL", session.licenseType)
        assertEquals(tenDaysLaterMs, session.expiresAtMillis)

        val display = LicenseSessionEvaluator.buildDisplayState(session, nowMillis = baseNowMs, timeZone = utc)
        assertEquals("TRIAL ACTIVE", display.badgeTitle)
        assertEquals("Trial", display.typeLabel)
        assertEquals(10L, display.daysRemaining)
        assertTrue(display.showExpiryReminder)
        assertFalse(display.isLifetime)
        assertTrue(!display.expiryDisplay.isNullOrBlank())
    }

    @Test
    fun activeTrial_beyond15Days_hidesReminderBanner() {
        val fortyDaysLaterMs = baseNowMs + 40L * 86_400_000L
        val isoFortyDays = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US).apply {
            timeZone = utc
        }.format(java.util.Date(fortyDaysLaterMs))

        val outcome = LicenseSessionEvaluator.evaluateSessionHttpResponse(
            httpStatus = 200,
            rawBody = """{"licensed":true,"status":"ACTIVE","licenseType":"TRIAL","expiresAt":"$isoFortyDays"}""",
            nowMillis = baseNowMs,
            timeZone = utc,
        ) as LicenceVerificationOutcome.Active

        val display = LicenseSessionEvaluator.buildDisplayState(outcome.session, nowMillis = baseNowMs, timeZone = utc)
        assertEquals("TRIAL ACTIVE", display.badgeTitle)
        assertEquals(40L, display.daysRemaining)
        assertFalse(display.showExpiryReminder)
    }

    @Test
    fun lifetimeLicence_displaysLifetimeBadge_andOmitsExpiryAndDaysRemaining() {
        val outcome = LicenseSessionEvaluator.evaluateSessionHttpResponse(
            httpStatus = 200,
            rawBody = """{"licensed":true,"status":"ACTIVE","licenseType":"LIFETIME","expiresAt":null}""",
            nowMillis = baseNowMs,
            timeZone = utc,
        ) as LicenceVerificationOutcome.Active

        assertNull(outcome.session.expiresAtMillis)
        val display = LicenseSessionEvaluator.buildDisplayState(outcome.session, nowMillis = baseNowMs, timeZone = utc)
        assertEquals("LIFETIME LICENCE", display.badgeTitle)
        assertEquals("Lifetime", display.typeLabel)
        assertNull(display.expiryDisplay)
        assertNull(display.daysRemaining)
        assertFalse(display.showExpiryReminder)
        assertTrue(display.isLifetime)
    }

    @Test
    fun pausedAndExpiredAndNotFoundAndWrongProject_rejectCorrectly() {
        val paused = LicenseSessionEvaluator.evaluateSessionHttpResponse(
            httpStatus = 403,
            rawBody = """{"error":"LICENSE_PAUSED","licensed":false,"status":"PAUSED","licenseType":"TRIAL"}""",
            nowMillis = baseNowMs,
            timeZone = utc,
        )
        assertTrue(paused is LicenceVerificationOutcome.Rejected)
        assertEquals("PAUSED", (paused as LicenceVerificationOutcome.Rejected).status)
        assertTrue(paused.message.contains("PAUSED"))

        val expired = LicenseSessionEvaluator.evaluateSessionHttpResponse(
            httpStatus = 403,
            rawBody = """{"error":"LICENSE_EXPIRED","licensed":false,"status":"EXPIRED","licenseType":"TRIAL","expiresAt":"2025-01-01T00:00:00.000Z"}""",
            nowMillis = baseNowMs,
            timeZone = utc,
        )
        assertTrue(expired is LicenceVerificationOutcome.Rejected)
        assertEquals("EXPIRED", (expired as LicenceVerificationOutcome.Rejected).status)
        assertTrue(expired.message.contains("EXPIRED"))

        val notFound = LicenseSessionEvaluator.evaluateSessionHttpResponse(
            httpStatus = 403,
            rawBody = """{"error":"LICENSE_NOT_FOUND","licensed":false,"status":"NOT_FOUND"}""",
            nowMillis = baseNowMs,
            timeZone = utc,
        )
        assertEquals("NOT_FOUND", (notFound as LicenceVerificationOutcome.Rejected).status)

        val wrongProject = LicenseSessionEvaluator.evaluateSessionHttpResponse(
            httpStatus = 403,
            rawBody = """{"error":"WRONG_PROJECT","licensed":false,"status":"WRONG_PROJECT"}""",
            nowMillis = baseNowMs,
            timeZone = utc,
        )
        assertEquals("WRONG_PROJECT", (wrongProject as LicenceVerificationOutcome.Rejected).status)
    }

    @Test
    fun activeStatusWithPastTrialExpiry_failsClosedAsExpired() {
        val pastIso = "2024-01-01T00:00:00.000Z"
        val outcome = LicenseSessionEvaluator.evaluateSessionHttpResponse(
            httpStatus = 200,
            rawBody = """{"licensed":true,"status":"ACTIVE","licenseType":"TRIAL","expiresAt":"$pastIso"}""",
            nowMillis = baseNowMs,
            timeZone = utc,
        )
        assertTrue(outcome is LicenceVerificationOutcome.Rejected)
        assertEquals("EXPIRED", (outcome as LicenceVerificationOutcome.Rejected).status)
    }

    @Test
    fun refreshToken_andTemporaryFailure_andRenewalTransition() {
        val refresh = LicenseSessionEvaluator.evaluateSessionHttpResponse(
            httpStatus = 200,
            rawBody = """{"customToken":"hdr.payload.sig"}""",
            nowMillis = baseNowMs,
            timeZone = utc,
        )
        assertTrue(refresh is LicenceVerificationOutcome.RefreshTokenRequired)
        assertEquals("hdr.payload.sig", (refresh as LicenceVerificationOutcome.RefreshTokenRequired).customToken)

        val transient = LicenseSessionEvaluator.evaluateSessionHttpResponse(
            httpStatus = 503,
            rawBody = """{"error":"LICENSE_SERVICE_UNAVAILABLE"}""",
            nowMillis = baseNowMs,
            timeZone = utc,
        )
        assertTrue(transient is LicenceVerificationOutcome.TemporaryFailure)

        // Renewal transition from paused -> lifetime active
        val paused = LicenseSessionEvaluator.evaluateSessionHttpResponse(
            httpStatus = 403,
            rawBody = """{"error":"LICENSE_PAUSED","status":"PAUSED","licenseType":"TRIAL"}""",
            nowMillis = baseNowMs,
            timeZone = utc,
        )
        assertTrue(paused is LicenceVerificationOutcome.Rejected)

        val renewed = LicenseSessionEvaluator.evaluateSessionHttpResponse(
            httpStatus = 200,
            rawBody = """{"licensed":true,"status":"ACTIVE","licenseType":"LIFETIME","expiresAt":null}""",
            nowMillis = baseNowMs,
            timeZone = utc,
        ) as LicenceVerificationOutcome.Active
        val display = LicenseSessionEvaluator.buildDisplayState(renewed.session, nowMillis = baseNowMs, timeZone = utc)
        assertEquals("LIFETIME LICENCE", display.badgeTitle)
    }
}
