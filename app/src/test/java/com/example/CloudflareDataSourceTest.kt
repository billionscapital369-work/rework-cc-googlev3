package com.example

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.example.data.BackendMode
import com.example.data.BackendModeConfig
import com.example.data.CloudflareClinicDataSource
import com.example.data.CloudflareHttpTransport
import com.example.data.CloudflareRepository
import com.example.data.CloudflareTokenStore
import com.example.domain.Clinic
import com.example.domain.ConsultationStatus
import com.example.domain.DoctorProfile
import com.example.domain.LicenceVerificationOutcome
import com.example.domain.MobileOwnership
import com.example.domain.OverrideType
import com.example.domain.PaymentMethod
import com.example.domain.PaymentStatus
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.IOException

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class CloudflareDataSourceTest {

    private class InMemoryTokenStore : CloudflareTokenStore {
        private val map = mutableMapOf<String, String>()
        override fun get(key: String): String? = map[key]
        override fun put(key: String, value: String?) {
            if (value == null) map.remove(key) else map[key] = value
        }
        override fun clear() = map.clear()
    }

    @Test
    fun runtimeModeResolution_requiresExplicitOptInAndHttpsUrl() {
        assertEquals(BackendMode.FIREBASE, BackendModeConfig.resolveRuntimeMode(false, "https://worker.example.dev"))
        assertEquals(BackendMode.FIREBASE, BackendModeConfig.resolveRuntimeMode(true, "http://insecure.local"))
        assertEquals(BackendMode.FIREBASE, BackendModeConfig.resolveRuntimeMode(true, ""))
        assertEquals(BackendMode.CLOUDFLARE, BackendModeConfig.resolveRuntimeMode(true, "https://clinic.example.workers.dev"))
    }

    @Test
    fun verifyLicenceStatus_handlesActivePausedAndNetworkFailure() = runTest {
        val context = ApplicationProvider.getApplicationContext<Context>()

        val activeRepo = CloudflareRepository(
            context = context,
            baseUrl = "https://clinic.example.workers.dev",
            backendMode = BackendMode.CLOUDFLARE,
            tokenStore = InMemoryTokenStore(),
            transport = CloudflareHttpTransport { _, _, _, _ ->
                200 to """{"licensed":true,"active":true,"status":"ACTIVE","licenseType":"LIFETIME"}"""
            },
        )
        assertTrue(activeRepo.verifyLicenceStatus() is LicenceVerificationOutcome.Active)

        val pausedRepo = CloudflareRepository(
            context = context,
            baseUrl = "https://clinic.example.workers.dev",
            backendMode = BackendMode.CLOUDFLARE,
            tokenStore = InMemoryTokenStore(),
            transport = CloudflareHttpTransport { _, _, _, _ ->
                403 to """{"licensed":false,"status":"PAUSED","error":"LICENSE_PAUSED"}"""
            },
        )
        val pausedOutcome = pausedRepo.verifyLicenceStatus()
        assertTrue(pausedOutcome is LicenceVerificationOutcome.Rejected)
        assertEquals("PAUSED", (pausedOutcome as LicenceVerificationOutcome.Rejected).status)

        val networkErrRepo = CloudflareRepository(
            context = context,
            baseUrl = "https://clinic.example.workers.dev",
            backendMode = BackendMode.CLOUDFLARE,
            tokenStore = InMemoryTokenStore(),
            transport = CloudflareHttpTransport { _, _, _, _ -> throw IOException("offline") },
        )
        assertTrue(networkErrRepo.verifyLicenceStatus() is LicenceVerificationOutcome.TemporaryFailure)
    }

    @Test
    fun dataSource_mapsStateAndExecutesBookingsQueueAndDailyClose() = runTest {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val calls = mutableListOf<String>()

        val transport = CloudflareHttpTransport { fullUrl, method, _, bodyJson ->
            calls.add("$method $fullUrl")
            when {
                fullUrl.endsWith("/v1/auth/login") -> {
                    200 to """{"accessToken":"jwt_1","refreshToken":"rf_1.sec","expiresIn":900,"user":{"uid":"owner_1","email":"doc@clinic.in","role":"ADMIN","clinicId":"clinic_1"}}"""
                }
                fullUrl.endsWith("/v1/clinics") && method == "GET" -> {
                    200 to """{"clinics":[{"id":"clinic_1","ownerUid":"owner_1","active":true,"clinicName":"Svanam Clinic","townOrCity":"Vijayapura","upiId":"svanam@upi","upiPayeeName":"Svanam Clinic","minAdvanceInr":100,"dailyCapacity":40,"sundayClosed":true}]}"""
                }
                fullUrl.contains("/v1/clinics/clinic_1/state") -> {
                    200 to """{"clinic":{"id":"clinic_1","ownerUid":"owner_1","active":true,"clinicName":"Svanam Clinic","townOrCity":"Vijayapura"},"doctors":[{"id":"DR001","clinicId":"clinic_1","doctorId":"DR001","name":"Dr. Test","specialization":"General","active":true}],"receptionists":[],"clinicAvailability":[],"doctorAvailability":[],"myAppointments":[],"staffAppointments":[{"id":"appt_1","clinicId":"clinic_1","doctorId":"DR001","operatingDate":"2026-12-17","queueNumber":1,"queueLabel":"Q-1","patientName":"Ramesh","mobileNumber":"9876543210","villageOrTown":"Vijayapura","queueStatus":"WAITING","paymentStatus":"PENDING","paymentMethod":"NONE"}],"auditLogs":[],"patientDirectory":[],"voiceAlertLogs":[]}"""
                }
                fullUrl.endsWith("/v1/bookings/online") -> {
                    val body = JSONObject(bodyJson ?: "{}")
                    assertEquals("clinic_1", body.optString("clinicId"))
                    200 to """{"booking":{"appointmentId":"appt_2","queueNumber":2,"queueLabel":"Q-2","bookingRef":"CQ-20261217-2","doctorName":"Dr. Test","doctorSpecialization":"General","reused":false}}"""
                }
                fullUrl.endsWith("/v1/bookings/walk-in") -> {
                    200 to """{"booking":{"appointmentId":"appt_3","queueNumber":3,"queueLabel":"Q-3","bookingRef":"CQ-20261217-3","bookingSource":"WALK_IN","queueStatus":"WAITING","paymentStatus":"VERIFIED","paymentMethod":"CASH","paidAmountInr":100,"arrived":true}}"""
                }
                fullUrl.endsWith("/v1/queue/start-consultation") -> 200 to """{"ok":true}"""
                fullUrl.endsWith("/v1/queue/complete-consultation") -> 200 to """{"ok":true}"""
                fullUrl.endsWith("/v1/queue/session-state") -> 200 to """{"ok":true}"""
                fullUrl.endsWith("/v1/appointments/verify-payment") -> 200 to """{"ok":true}"""
                fullUrl.endsWith("/v1/daily-close") -> 200 to """{"ok":true,"closedDate":"2026-12-17"}"""
                else -> 404 to """{"error":"NOT_FOUND"}"""
            }
        }

        val repo = CloudflareRepository(
            context = context,
            baseUrl = "https://clinic.example.workers.dev",
            backendMode = BackendMode.CLOUDFLARE,
            tokenStore = InMemoryTokenStore(),
            transport = transport,
        )
        repo.login("doc@clinic.in", "StrongPass123!")
        val ds = CloudflareClinicDataSource(repo)

        val clinics = ds.observeActiveClinics().first()
        assertEquals(1, clinics.size)
        assertEquals("Svanam Clinic", clinics.first().clinicName)

        val clinic = Clinic(id = "clinic_1", ownerUid = "owner_1", clinicName = "Svanam Clinic")
        val doctor = DoctorProfile(id = "DR001", clinicId = "clinic_1", doctorId = "DR001", name = "Dr. Test")

        val onlineRes = ds.bookOnlineAppointment(
            clinic = clinic,
            doctor = doctor,
            operatingDate = "2026-12-17",
            patientName = "Asha",
            mobileNumber = "9876543211",
            villageOrTown = "Indi",
            mobileOwnership = MobileOwnership.PATIENT_OWN,
            upiAlreadyOpened = false,
        )
        assertTrue(onlineRes.isSuccess)
        assertEquals("Q-2", onlineRes.getOrThrow().appointment.queueLabel)

        val walkInRes = ds.registerWalkInAppointment(
            clinicId = "clinic_1",
            operatingDate = "2026-12-17",
            patientName = "Basava",
            mobileNumber = "9876543212",
            villageOrTown = "Sindagi",
            mobileOwnership = MobileOwnership.PATIENT_OWN,
            paymentMethod = PaymentMethod.CASH,
            paymentVerifiedNow = true,
            paidAmountInr = 100L,
            overrideType = OverrideType.NONE,
            overrideReason = "",
            doctorId = "DR001",
        )
        assertTrue(walkInRes.isSuccess)
        assertEquals(PaymentStatus.VERIFIED.name, walkInRes.getOrThrow().appointment.paymentStatus)

        val appt = onlineRes.getOrThrow().appointment
        assertTrue(ds.startConsultationForPatient(clinic, appt, null, doctor).isSuccess)
        assertTrue(ds.completeCurrentConsultation(clinic, appt, doctor).isSuccess)
        assertTrue(ds.updateConsultationSessionState(clinic, ConsultationStatus.PAUSED, "2026-12-17", "Lunch", doctor).isSuccess)
        assertTrue(ds.verifyArrivalAndPayment(clinic, appt, true, PaymentStatus.VERIFIED, PaymentMethod.UPI, 100L).isSuccess)
        assertTrue(ds.recordDailyRegisterClosure(clinic, "2026-12-17", listOf(appt)).isSuccess)
    }
}
