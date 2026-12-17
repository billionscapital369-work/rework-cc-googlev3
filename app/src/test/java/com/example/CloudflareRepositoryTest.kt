package com.example

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.example.data.BackendMode
import com.example.data.BackendModeConfig
import com.example.data.CloudflareHttpTransport
import com.example.data.CloudflareRepository
import com.example.data.CloudflareTokenStore
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.test.runTest
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.atomic.AtomicInteger

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class CloudflareRepositoryTest {

    private class InMemoryTestTokenStore : CloudflareTokenStore {
        private val map = mutableMapOf<String, String>()
        override fun get(key: String): String? = map[key]
        override fun put(key: String, value: String?) {
            if (value == null) map.remove(key) else map[key] = value
        }
        override fun clear() = map.clear()
    }

    @Test
    fun backendModeConfig_disablesCloudflareByDefault() {
        assertEquals(BackendMode.FIREBASE, BackendModeConfig.activeMode())
        assertEquals(BackendMode.CLOUDFLARE, BackendModeConfig.activeMode(enableCloudflare = true))
    }

    @Test
    fun cloudflareRepository_failsClosedWhenDisabledByDefault() = runTest {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val repo = CloudflareRepository(
            context = context,
            baseUrl = "https://clinicqueue-staging.example.workers.dev",
            tokenStore = InMemoryTestTokenStore()
        )
        try {
            repo.listClinics()
            fail("Expected CLOUDFLARE_MODE_DISABLED")
        } catch (ex: IllegalStateException) {
            assertEquals("CLOUDFLARE_MODE_DISABLED", ex.message)
        }
    }

    @Test
    fun loginAndRegister_alignWithNestedUserContractAndPatientOnlyRegistration() = runTest {
        val context = ApplicationProvider.getApplicationContext<Context>()
        var lastRegisterBody: JSONObject? = null
        val transport = CloudflareHttpTransport { fullUrl, _, _, bodyJson ->
            when {
                fullUrl.endsWith("/v1/auth/register") -> {
                    lastRegisterBody = JSONObject(bodyJson ?: "{}")
                    201 to """{"uid":"u_1","email":"pat@clinicqueue.in","role":"PATIENT","user":{"uid":"u_1","email":"pat@clinicqueue.in","role":"PATIENT"}}"""
                }
                fullUrl.endsWith("/v1/auth/login") -> {
                    200 to """{"accessToken":"jwt_access_1","refreshToken":"rf_1.sec","expiresIn":900,"user":{"uid":"u_doc_1","email":"doc@clinicqueue.in","role":"DOCTOR","clinicId":"clinic-alpha"}}"""
                }
                else -> 404 to """{"error":"NOT_FOUND"}"""
            }
        }

        val repo = CloudflareRepository(
            context = context,
            baseUrl = "https://clinicqueue-staging.example.workers.dev",
            backendMode = BackendMode.CLOUDFLARE,
            tokenStore = InMemoryTestTokenStore(),
            transport = transport
        )

        repo.register("pat@clinicqueue.in", "StrongPass123!")
        assertEquals("PATIENT", lastRegisterBody?.optString("role"))

        repo.login("doc@clinicqueue.in", "StrongPass123!")
        assertEquals("jwt_access_1", repo.accessToken)
        assertEquals("rf_1.sec", repo.refreshToken)
        assertEquals("u_doc_1", repo.currentUserUid)
        assertEquals("DOCTOR", repo.currentUserRole)
        assertEquals("clinic-alpha", repo.currentClinicId)
        assertTrue(repo.tokenExpiresAtMs > System.currentTimeMillis())

        repo.clearSession()
        assertNull(repo.accessToken)
    }

    @Test
    fun concurrent401Responses_shareSingleFlightRefreshWithoutDuplicateRefreshRequests() = runTest {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val tokenStore = InMemoryTestTokenStore()
        val refreshCount = AtomicInteger(0)

        val transport = CloudflareHttpTransport { fullUrl, _, headers, _ ->
            when {
                fullUrl.endsWith("/v1/auth/login") -> {
                    200 to """{"accessToken":"stale_jwt","refreshToken":"rf_initial.sec","expiresIn":900,"user":{"uid":"u_1","email":"u@c.in","role":"PATIENT"}}"""
                }
                fullUrl.endsWith("/v1/auth/refresh") -> {
                    val count = refreshCount.incrementAndGet()
                    200 to """{"accessToken":"fresh_jwt_$count","refreshToken":"rf_rotated_$count.sec","expiresIn":900}"""
                }
                fullUrl.endsWith("/v1/auth/me") -> {
                    if (headers["Authorization"] == "Bearer stale_jwt") {
                        401 to """{"error":"TOKEN_EXPIRED"}"""
                    } else {
                        200 to """{"user":{"uid":"u_1","email":"u@c.in","role":"PATIENT"}}"""
                    }
                }
                else -> 404 to """{"error":"NOT_FOUND"}"""
            }
        }

        val repo = CloudflareRepository(
            context = context,
            baseUrl = "https://clinicqueue-staging.example.workers.dev",
            backendMode = BackendMode.CLOUDFLARE,
            tokenStore = tokenStore,
            transport = transport
        )
        repo.login("u@c.in", "Password123!")

        val results = listOf(
            async { repo.getCurrentUser() },
            async { repo.getCurrentUser() },
            async { repo.getCurrentUser() }
        ).awaitAll()

        assertEquals(1, refreshCount.get())
        assertEquals(3, results.size)
        assertEquals("fresh_jwt_1", repo.accessToken)
    }
}
