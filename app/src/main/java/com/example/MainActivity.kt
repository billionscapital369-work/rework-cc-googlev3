package com.example

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.example.notification.ClinicQueueFirebaseMessagingService
import com.example.util.KannadaVoiceAlertHelper
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.filled.AdminPanelSettings
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.CloudSync
import androidx.compose.material.icons.filled.EventAvailable
import androidx.compose.material.icons.filled.MedicalServices
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.SupportAgent
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.credentials.CredentialManager
import androidx.lifecycle.ViewModelProvider.AndroidViewModelFactory.Companion.APPLICATION_KEY
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.example.auth.signOutUser
import com.example.data.BackendMode
import com.example.data.BackendModeConfig
import com.example.data.ClinicDataSource
import com.example.data.ClinicRepository
import com.example.data.CloudflareClinicDataSource
import com.example.data.CloudflareRepository
import com.example.domain.AppLanguage
import com.example.domain.AppRole
import com.example.domain.QueueBusinessRules
import com.example.domain.QueueStatus
import com.example.domain.SyncState
import com.example.localization.AppStrings
import com.example.ui.admin.ClinicAdminScreen
import com.example.ui.auth.AuthScreen
import com.example.ui.components.LanguageSwitcherRow
import com.example.ui.doctor.DoctorDashboardScreen
import com.example.ui.patient.PatientBookingScreen
import com.example.ui.receptionist.ReceptionistScreen
import com.example.ui.theme.ClinicQueueTheme
import com.example.ui.theme.StatusInTownContainer
import com.example.ui.theme.StatusInTownDarkGreen
import com.example.ui.theme.StatusUnavailableContainer
import com.example.ui.theme.StatusUnavailableRed
import com.example.ui.theme.StatusWarningAmber
import com.example.ui.theme.StatusWarningContainer
import com.example.util.ImageEncodingHelper
import com.example.util.NetworkConnectivityMonitor
import com.example.viewmodel.ClinicViewModel
import com.example.viewmodel.UiState
import com.google.firebase.Firebase
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.auth
import com.google.firebase.firestore.FirebaseFirestore
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.material3.OutlinedButton
import androidx.compose.ui.text.style.TextAlign
import com.example.domain.LicenceVerificationOutcome
import com.example.domain.LicenseSessionEvaluator
import com.example.domain.LicensedSession
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

private const val LICENSED_CLINIC_API = "https://clinicqueue-licensed-clinic-api.ezygames1234.workers.dev"

private suspend fun verifyLicensedSession(projectId: String): LicenceVerificationOutcome = withContext(Dispatchers.IO) {
    val user = Firebase.auth.currentUser
        ?: return@withContext LicenceVerificationOutcome.Rejected(
            status = "UNAUTHENTICATED",
            licenseType = null,
            expiresAtMillis = null,
            expiresAtHasTime = false,
            message = "Sign in before checking the clinic licence.",
        )
    val token = runCatching { user.getIdToken(false).await().token }.getOrNull()
        ?: return@withContext LicenceVerificationOutcome.TemporaryFailure(
            "Could not obtain Firebase sign-in token. Check your connection and retry."
        )
    val connection = (URL("$LICENSED_CLINIC_API/v1/session").openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        connectTimeout = 10_000
        readTimeout = 10_000
        doOutput = true
        setRequestProperty("Authorization", "Bearer $token")
        setRequestProperty("Content-Type", "application/json")
    }
    try {
        val payload = JSONObject().apply {
            if (projectId.isNotBlank()) put("projectId", projectId)
        }.toString()
        connection.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
        val status = connection.responseCode
        val body = (if (status in 200..299) connection.inputStream else connection.errorStream)
            ?.bufferedReader()?.use { it.readText() }.orEmpty()
        LicenseSessionEvaluator.evaluateSessionHttpResponse(status, body)
    } catch (_: IOException) {
        LicenceVerificationOutcome.TemporaryFailure(
            "Cannot reach ClinicQueue licence service. Check your internet connection and retry."
        )
    } catch (error: Exception) {
        LicenceVerificationOutcome.TemporaryFailure(
            error.message ?: "ClinicQueue licence verification could not complete. Please retry."
        )
    } finally {
        connection.disconnect()
    }
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            var activeThemeId by rememberSaveable { mutableStateOf("teal") }
            ClinicQueueTheme(themeId = activeThemeId) {
                ClinicQueueRoot(onThemeChanged = { activeThemeId = it })
            }
        }
    }
}

@Composable
private fun ClinicQueueRoot(onThemeChanged: (String) -> Unit) {
    val context = LocalContext.current
    val runtimeBackendMode = remember { BackendModeConfig.resolveRuntimeMode() }
    val isCloudflareMode = runtimeBackendMode == BackendMode.CLOUDFLARE
    val cloudflareRepo = remember(isCloudflareMode, context) {
        if (isCloudflareMode) {
            CloudflareRepository(
                context = context.applicationContext,
                baseUrl = BuildConfig.CLOUDFLARE_API_BASE_URL,
                wsBaseUrl = BuildConfig.CLOUDFLARE_WS_BASE_URL,
                backendMode = BackendMode.CLOUDFLARE,
            )
        } else {
            null
        }
    }

    var currentUser by remember {
        mutableStateOf(if (isCloudflareMode) null else Firebase.auth.currentUser)
    }
    var cfAuthRestoring by remember { mutableStateOf(isCloudflareMode) }
    var cfUserId by remember {
        mutableStateOf(if (isCloudflareMode) cloudflareRepo?.currentUserUid else null)
    }
    var cfUserEmail by remember {
        mutableStateOf(if (isCloudflareMode) cloudflareRepo?.currentUserEmail else null)
    }
    var preAuthLanguage by rememberSaveable { mutableStateOf(AppLanguage.ENGLISH.name) }

    LaunchedEffect(isCloudflareMode, cloudflareRepo) {
        if (isCloudflareMode && cloudflareRepo != null) {
            val restored = cloudflareRepo.restoreSession()
            if (restored) {
                cfUserId = cloudflareRepo.currentUserUid
                cfUserEmail = cloudflareRepo.currentUserEmail.orEmpty()
            } else {
                cfUserId = null
                cfUserEmail = null
            }
            cfAuthRestoring = false
        }
    }

    DisposableEffect(isCloudflareMode) {
        if (isCloudflareMode) {
            onDispose { }
        } else {
            val listener = FirebaseAuth.AuthStateListener { auth ->
                currentUser = auth.currentUser
            }
            Firebase.auth.addAuthStateListener(listener)
            onDispose { Firebase.auth.removeAuthStateListener(listener) }
        }
    }

    val activeUid = if (isCloudflareMode) cfUserId else currentUser?.uid
    val activeEmail = if (isCloudflareMode) cfUserEmail.orEmpty() else currentUser?.email.orEmpty()
    val gateScope = rememberCoroutineScope()
    val credentialManager = remember(isCloudflareMode, context) {
        if (isCloudflareMode) null else CredentialManager.create(context)
    }
    val clinicProjectId = remember(isCloudflareMode) {
        if (isCloudflareMode) "" else runCatching { FirebaseApp.getInstance().options.projectId.orEmpty() }.getOrDefault("")
    }

    var licenceActive by remember(activeUid) { mutableStateOf(false) }
    var licenceDetails by remember(activeUid) { mutableStateOf<LicensedSession?>(null) }
    var licenceError by remember(activeUid) { mutableStateOf("") }
    var licenceRejectedStatus by remember(activeUid) { mutableStateOf<String?>(null) }
    var licenceTransientWarning by remember(activeUid) { mutableStateOf("") }
    var licenceRetry by remember(activeUid) { mutableStateOf(0) }

    LaunchedEffect(activeUid, licenceRetry, isCloudflareMode) {
        licenceActive = false
        licenceError = ""
        licenceRejectedStatus = null
        licenceTransientWarning = ""
        if (activeUid != null) {
            var transientFailures = 0
            while (true) {
                val outcome = if (isCloudflareMode && cloudflareRepo != null) {
                    cloudflareRepo.verifyLicenceStatus()
                } else {
                    verifyLicensedSession(clinicProjectId)
                }
                when (outcome) {
                    is LicenceVerificationOutcome.RefreshTokenRequired -> {
                        if (isCloudflareMode) {
                            licenceActive = false
                            licenceRejectedStatus = "UNAVAILABLE"
                            licenceError = "Unexpected token refresh request."
                            break
                        }
                        try {
                            Firebase.auth.signInWithCustomToken(outcome.customToken).await()
                            continue
                        } catch (error: Exception) {
                            licenceActive = false
                            licenceRejectedStatus = "UNAVAILABLE"
                            licenceError = error.message ?: "Could not refresh ClinicQueue licensed session."
                            break
                        }
                    }
                    is LicenceVerificationOutcome.Active -> {
                        transientFailures = 0
                        licenceDetails = outcome.session
                        licenceActive = true
                        licenceError = ""
                        licenceRejectedStatus = null
                        licenceTransientWarning = ""
                        val now = System.currentTimeMillis()
                        val expiresAt = outcome.session.expiresAtMillis
                        val nextCheckDelayMs = if (
                            !outcome.session.licenseType.equals("LIFETIME", ignoreCase = true) &&
                            expiresAt != null
                        ) {
                            minOf(10 * 60 * 1000L, (expiresAt - now).coerceAtLeast(1_000L))
                        } else {
                            10 * 60 * 1000L
                        }
                        delay(nextCheckDelayMs)
                    }
                    is LicenceVerificationOutcome.Rejected -> {
                        licenceActive = false
                        licenceDetails = LicensedSession(
                            active = false,
                            status = outcome.status,
                            licenseType = outcome.licenseType,
                            expiresAtMillis = outcome.expiresAtMillis,
                            expiresAtHasTime = outcome.expiresAtHasTime,
                        )
                        licenceRejectedStatus = outcome.status
                        licenceError = outcome.message
                        licenceTransientWarning = ""
                        break
                    }
                    is LicenceVerificationOutcome.TemporaryFailure -> {
                        if (!licenceActive) {
                            licenceRejectedStatus = "UNAVAILABLE"
                            licenceError = outcome.message
                            licenceTransientWarning = ""
                            break
                        }
                        val trialExpiredNow = licenceDetails?.let {
                            !it.licenseType.equals("LIFETIME", ignoreCase = true) &&
                                it.expiresAtMillis != null &&
                                it.expiresAtMillis <= System.currentTimeMillis()
                        } == true
                        if (trialExpiredNow) {
                            licenceActive = false
                            licenceRejectedStatus = "EXPIRED"
                            licenceError = "Your ClinicQueue trial licence has expired. Reconnect to the internet and renew to continue."
                            licenceTransientWarning = ""
                            break
                        }
                        transientFailures++
                        if (transientFailures >= 3) {
                            licenceActive = false
                            licenceRejectedStatus = "UNAVAILABLE"
                            licenceError = outcome.message
                            licenceTransientWarning = ""
                            break
                        }
                        licenceTransientWarning = "Temporary licence verification delay (${transientFailures}/2): ${outcome.message}"
                        delay(30_000L)
                    }
                }
            }
        }
    }
    if (cfAuthRestoring) {
        Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
        }
    } else if (activeUid == null) {
        AuthScreen(
            selectedLanguage = AppLanguage.entries.firstOrNull { it.name == preAuthLanguage } ?: AppLanguage.ENGLISH,
            onLanguageSelected = { preAuthLanguage = it.name },
            onAuthSuccess = {
                if (isCloudflareMode && cloudflareRepo != null) {
                    cfUserId = cloudflareRepo.currentUserUid
                    cfUserEmail = cloudflareRepo.currentUserEmail.orEmpty()
                } else {
                    currentUser = Firebase.auth.currentUser
                }
            },
            cloudflareRepository = cloudflareRepo,
        )
    } else if (!licenceActive) {
        val gateHeadline = when (licenceRejectedStatus) {
            "PAUSED" -> "LICENCE PAUSED"
            "EXPIRED" -> "LICENCE EXPIRED"
            "NOT_FOUND" -> "LICENCE NOT REGISTERED"
            "WRONG_PROJECT" -> "PROJECT LICENCE MISMATCH"
            else -> "ClinicQueue licence verification required"
        }
        Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Column(
                modifier = Modifier.fillMaxSize().padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                if (licenceError.isBlank()) {
                    CircularProgressIndicator()
                    Spacer(modifier = Modifier.height(16.dp))
                    Text("Verifying ClinicQueue licence…", style = MaterialTheme.typography.titleMedium)
                } else {
                    Text(
                        text = gateHeadline,
                        style = MaterialTheme.typography.headlineSmall,
                        fontWeight = FontWeight.Bold,
                        color = StatusUnavailableRed,
                        textAlign = TextAlign.Center,
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    Text(
                        text = licenceError,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                    )
                    Spacer(modifier = Modifier.height(20.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Button(
                            onClick = { licenceError = ""; licenceRejectedStatus = null; licenceActive = false; licenceRetry++ },
                            modifier = Modifier.testTag("retry_licence_button"),
                        ) {
                            Text("Retry Verification")
                        }
                        OutlinedButton(
                            onClick = {
                                if (isCloudflareMode && cloudflareRepo != null) {
                                    gateScope.launch {
                                        runCatching { cloudflareRepo.logout() }
                                        cfUserId = null
                                        cfUserEmail = null
                                    }
                                } else if (credentialManager != null) {
                                    signOutUser(credentialManager = credentialManager, scope = gateScope)
                                }
                            },
                            modifier = Modifier.testTag("licence_sign_out_button"),
                        ) {
                            Text("Sign Out")
                        }
                    }
                }
            }
        }
    } else {
        key(activeUid) {
            AuthenticatedClinicApp(
                currentUserId = activeUid,
                currentUserEmail = activeEmail,
                licenceDetails = licenceDetails,
                licenceTransientWarning = licenceTransientWarning,
                onRefreshLicence = { licenceRetry++ },
                initialLanguage = AppLanguage.entries.firstOrNull { it.name == preAuthLanguage } ?: AppLanguage.ENGLISH,
                onThemeChanged = onThemeChanged,
                cloudflareRepo = cloudflareRepo,
                onCloudflareSignedOut = {
                    cfUserId = null
                    cfUserEmail = null
                },
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AuthenticatedClinicApp(
    currentUserId: String,
    currentUserEmail: String,
    licenceDetails: LicensedSession?,
    licenceTransientWarning: String,
    onRefreshLicence: () -> Unit,
    initialLanguage: AppLanguage,
    onThemeChanged: (String) -> Unit,
    cloudflareRepo: CloudflareRepository? = null,
    onCloudflareSignedOut: () -> Unit = {},
) {
    val context = LocalContext.current
    val uriHandler = LocalUriHandler.current
    val scope = rememberCoroutineScope()
    val isCloudflareMode = cloudflareRepo != null
    val credentialManager = remember(isCloudflareMode, context) {
        if (isCloudflareMode) null else CredentialManager.create(context)
    }

    val viewModel: ClinicViewModel = viewModel(
        key = currentUserId,
        factory = viewModelFactory {
            initializer {
                val app = checkNotNull(this[APPLICATION_KEY]) {
                    "APPLICATION_KEY missing from CreationExtras"
                }
                val dataSource: ClinicDataSource = if (cloudflareRepo != null) {
                    CloudflareClinicDataSource(cloudflareRepo)
                } else {
                    val databaseId = app.getString(R.string.firestore_database_id)
                    val db = FirebaseFirestore.getInstance(databaseId)
                    ClinicRepository(db)
                }
                ClinicViewModel(
                    repository = dataSource,
                    currentUserId = currentUserId,
                    currentUserEmail = currentUserEmail,
                    isOnlineFlow = NetworkConnectivityMonitor.observeIsOnline(app),
                )
            }
        },
    )

    LaunchedEffect(initialLanguage) {
        viewModel.selectLanguage(initialLanguage)
    }

    val language by viewModel.selectedLanguage.collectAsStateWithLifecycle()
    val activeRole by viewModel.activeRole.collectAsStateWithLifecycle()
    val clinicsState by viewModel.clinicsState.collectAsStateWithLifecycle()
    val selectedClinic by viewModel.selectedClinic.collectAsStateWithLifecycle()
    LaunchedEffect(selectedClinic?.id, selectedClinic?.themeId) {
        onThemeChanged(selectedClinic?.themeId ?: "teal")
    }
    val selectedDateKey by viewModel.selectedDateKey.collectAsStateWithLifecycle()
    val availabilityState by viewModel.availabilityPlans.collectAsStateWithLifecycle()
    val doctorAvailabilityState by viewModel.doctorAvailabilityPlans.collectAsStateWithLifecycle()
    val myAppointmentsState by viewModel.myAppointments.collectAsStateWithLifecycle()
    val staffAppointmentsState by viewModel.staffAppointments.collectAsStateWithLifecycle()
    val auditLogsState by viewModel.auditLogs.collectAsStateWithLifecycle()
    val doctorsState by viewModel.doctors.collectAsStateWithLifecycle()
    val receptionistsState by viewModel.receptionists.collectAsStateWithLifecycle()
    val voiceAlertLogsState by viewModel.voiceAlertLogs.collectAsStateWithLifecycle()
    val patientDirectoryState by viewModel.patientDirectory.collectAsStateWithLifecycle()
    val linkedDoctorProfile by viewModel.linkedDoctorProfile.collectAsStateWithLifecycle()
    val hasAdminAccess by viewModel.hasAdminAccess.collectAsStateWithLifecycle()
    val hasReceptionAccess by viewModel.hasReceptionAccess.collectAsStateWithLifecycle()
    val hasDoctorAccess by viewModel.hasDoctorAccess.collectAsStateWithLifecycle()
    val lastBookingOutcome by viewModel.lastBookingOutcome.collectAsStateWithLifecycle()
    val isBusy by viewModel.isBusy.collectAsStateWithLifecycle()
    val feedback by viewModel.feedback.collectAsStateWithLifecycle()
    val syncState by viewModel.syncState.collectAsStateWithLifecycle()

    val doctorProfiles = (doctorsState as? UiState.Success)?.data.orEmpty()
    val receptionistProfiles = (receptionistsState as? UiState.Success)?.data.orEmpty()

    var notificationsPermitted by remember {
        mutableStateOf(
            (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
                NotificationManagerCompat.from(context).areNotificationsEnabled()
        )
    }
    var askedNotifPermission by rememberSaveable { mutableStateOf(false) }
    val notifPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission(),
    ) { granted ->
        notificationsPermitted = granted && NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    LaunchedEffect(selectedClinic?.id) {
        if (selectedClinic != null &&
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !askedNotifPermission &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            askedNotifPermission = true
            notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    LaunchedEffect(isCloudflareMode, selectedClinic?.id, notificationsPermitted) {
        if (isCloudflareMode) return@LaunchedEffect
        val clinic = selectedClinic ?: return@LaunchedEffect
        val osEnabled = (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
            NotificationManagerCompat.from(context).areNotificationsEnabled()
        val token = runCatching { FirebaseMessaging.getInstance().token.await() }.getOrNull()
        if (!token.isNullOrBlank()) {
            viewModel.syncPatientFcmToken(clinic.id, token, osEnabled)
        }
    }

    // Patient-side foreground fallback when a fresh server alert updates the patient's own booking
    LaunchedEffect(myAppointmentsState, selectedClinic?.id, notificationsPermitted) {
        val clinic = selectedClinic ?: return@LaunchedEffect
        val bookings = (myAppointmentsState as? UiState.Success)?.data.orEmpty()
        val today = QueueBusinessRules.todayIstDateKey()
        val nowMs = System.currentTimeMillis()
        val prefs = context.getSharedPreferences(ClinicQueueFirebaseMessagingService.PREFS_NAME, Context.MODE_PRIVATE)
        val seenIds = prefs.getStringSet(ClinicQueueFirebaseMessagingService.KEY_ALERTED_EVENTS, emptySet()).orEmpty().toMutableSet()
        var updated = false

        bookings.forEach { appt ->
            val eventKey = appt.voiceAlertEventId.trim()
            val alertAgeMs = appt.lastVoiceAlertAt?.toDate()?.time?.let { nowMs - it } ?: Long.MAX_VALUE
            if (appt.bookedByUid == currentUserId &&
                appt.operatingDate == today &&
                appt.queueStatusEnum() == QueueStatus.WAITING &&
                eventKey.isNotBlank() &&
                alertAgeMs in 0L..300_000L &&
                !seenIds.contains(eventKey)
            ) {
                seenIds.add(eventKey)
                updated = true
                if (notificationsPermitted) {
                    KannadaVoiceAlertHelper.showPatientNotification(
                        context = context.applicationContext,
                        patientName = appt.patientName,
                        queueLabel = appt.queueLabel(),
                        clinicName = clinic.clinicName,
                        announcementText = KannadaVoiceAlertHelper.DEFAULT_ANNOUNCEMENT,
                    )
                }
                KannadaVoiceAlertHelper.playReadinessAlert(
                    context = context.applicationContext,
                    customText = KannadaVoiceAlertHelper.DEFAULT_ANNOUNCEMENT,
                    forceEvenIfSilent = false,
                )
            }
        }
        if (updated) {
            prefs.edit().putStringSet(
                ClinicQueueFirebaseMessagingService.KEY_ALERTED_EVENTS,
                seenIds.toList().takeLast(50).toSet(),
            ).apply()
        }
    }
    val strings = remember(language) { AppStrings.forLanguage(language) }
    val clinicLogoBitmap = remember(selectedClinic?.logoImageData) {
        ImageEncodingHelper.decodeBase64ImageBitmap(selectedClinic?.logoImageData.orEmpty())
    }

    val licenceDisplay = remember(licenceDetails) {
        LicenseSessionEvaluator.buildDisplayState(licenceDetails)
    }

    // Automatically open First-Time Clinic Setup on genuinely fresh install; prevent unauthorized tab stickiness
    LaunchedEffect(clinicsState, activeRole, hasDoctorAccess, hasReceptionAccess, hasAdminAccess) {
        val clinicsList = (clinicsState as? UiState.Success)?.data
        if (clinicsList != null && clinicsList.isEmpty()) {
            if (activeRole != AppRole.ADMIN) {
                viewModel.selectRole(AppRole.ADMIN)
            }
        } else {
            when (activeRole) {
                AppRole.DOCTOR -> if (!hasDoctorAccess) viewModel.selectRole(AppRole.PATIENT)
                AppRole.RECEPTIONIST -> if (!hasReceptionAccess) viewModel.selectRole(AppRole.PATIENT)
                AppRole.ADMIN -> if (!hasAdminAccess) viewModel.selectRole(AppRole.PATIENT)
                AppRole.PATIENT -> Unit
            }
        }
    }

    BackHandler(enabled = activeRole != AppRole.PATIENT && selectedClinic != null) {
        viewModel.selectRole(AppRole.PATIENT)
    }

    LaunchedEffect(feedback?.id) {
        if (feedback != null) {
            delay(4500L)
            viewModel.clearFeedback()
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (clinicLogoBitmap != null) {
                            Image(
                                bitmap = clinicLogoBitmap.asImageBitmap(),
                                contentDescription = selectedClinic?.clinicName ?: strings.appTitle,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.size(36.dp).clip(RoundedCornerShape(8.dp)),
                            )
                        }
                        Column {
                            Text(
                                text = selectedClinic?.clinicName?.takeIf { it.isNotBlank() } ?: strings.appTitle,
                                style = MaterialTheme.typography.titleLarge,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = selectedClinic?.townOrCity?.takeIf { it.isNotBlank() } ?: strings.appSubtitle,
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                },
                actions = {
                    LanguageSwitcherRow(
                        selected = language,
                        onSelect = viewModel::selectLanguage,
                        modifier = Modifier.padding(end = 4.dp),
                    )
                    IconButton(
                        onClick = {
                            if (cloudflareRepo != null) {
                                scope.launch {
                                    runCatching { cloudflareRepo.logout() }
                                    onCloudflareSignedOut()
                                }
                            } else if (credentialManager != null) {
                                signOutUser(credentialManager = credentialManager, scope = scope)
                            }
                        },
                        modifier = Modifier.testTag("sign_out_button"),
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.Logout,
                            contentDescription = strings.signOut,
                        )
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surface),
            )
        },
        bottomBar = {
            Column(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = "Developer: www.svanamsofts.com — Vijayapura",
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { uriHandler.openUri("https://www.svanamsofts.com") }
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    color = MaterialTheme.colorScheme.primary,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                )
                if (selectedClinic != null) {
                    NavigationBar(windowInsets = WindowInsets.navigationBars) {
                        NavigationBarItem(
                            selected = activeRole == AppRole.PATIENT,
                            onClick = { viewModel.selectRole(AppRole.PATIENT) },
                            icon = { Icon(Icons.Filled.EventAvailable, contentDescription = strings.navPatient) },
                            label = { Text(strings.navPatient) },
                            modifier = Modifier.testTag("nav_patient"),
                        )
                        if (hasDoctorAccess) {
                            NavigationBarItem(
                                selected = activeRole == AppRole.DOCTOR,
                                onClick = { viewModel.selectRole(AppRole.DOCTOR) },
                                icon = { Icon(Icons.Filled.MedicalServices, contentDescription = strings.navDoctor) },
                                label = { Text(strings.navDoctor) },
                                modifier = Modifier.testTag("nav_doctor"),
                            )
                        }
                        if (hasReceptionAccess) {
                            NavigationBarItem(
                                selected = activeRole == AppRole.RECEPTIONIST,
                                onClick = { viewModel.selectRole(AppRole.RECEPTIONIST) },
                                icon = { Icon(Icons.Filled.SupportAgent, contentDescription = strings.navReception) },
                                label = { Text(strings.navReception) },
                                modifier = Modifier.testTag("nav_reception"),
                            )
                        }
                        if (hasAdminAccess) {
                            NavigationBarItem(
                                selected = activeRole == AppRole.ADMIN,
                                onClick = { viewModel.selectRole(AppRole.ADMIN) },
                                icon = { Icon(Icons.Filled.AdminPanelSettings, contentDescription = strings.navAdmin) },
                                label = { Text(strings.navAdmin) },
                                modifier = Modifier.testTag("nav_admin"),
                            )
                        }
                    }
                }
            }
        },
    ) { innerPadding ->
        Column(
            modifier = Modifier.fillMaxSize().padding(innerPadding),
        ) {
            if (licenceTransientWarning.isNotBlank()) {
                Surface(
                    color = StatusWarningContainer,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp).testTag("licence_transient_warning"),
                ) {
                    Text(
                        text = licenceTransientWarning,
                        color = StatusWarningAmber,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                    )
                }
            }

            if (licenceDisplay.showExpiryReminder && licenceDisplay.daysRemaining != null) {
                val reminderDays = licenceDisplay.daysRemaining
                Surface(
                    color = StatusWarningContainer,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp).testTag("licence_expiry_reminder"),
                ) {
                    Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
                        Text(
                            text = if (reminderDays <= 1L) "LICENCE EXPIRY WARNING" else "LICENCE EXPIRY REMINDER",
                            color = StatusWarningAmber,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = if (reminderDays <= 1L) "Your ClinicQueue licence expires within 24 hours. Please arrange renewal immediately." else "Your ClinicQueue licence expires in $reminderDays days. Please arrange renewal.",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                        )
                        licenceDisplay.expiryDisplay?.let { Text("Expiry: $it", style = MaterialTheme.typography.bodySmall) }
                    }
                }
            }

            val backendLabel = if (isCloudflareMode) "Cloudflare" else "Firebase"
            val strip = when (syncState) {
                SyncState.LIVE_SYNCED -> SyncStripStyle(StatusInTownContainer.copy(alpha = 0.7f), StatusInTownDarkGreen, Icons.Filled.CloudDone, "Live Synced with $backendLabel")
                SyncState.SYNCING -> SyncStripStyle(StatusWarningContainer.copy(alpha = 0.8f), StatusWarningAmber, Icons.Filled.CloudSync, "Syncing live queue with $backendLabel...")
                SyncState.OFFLINE_CACHE -> SyncStripStyle(StatusUnavailableContainer, StatusUnavailableRed, Icons.Filled.CloudOff, "Offline — viewing cached queue; bookings require live connection")
            }
            Surface(color = strip.bg, modifier = Modifier.fillMaxWidth().testTag("sync_status_strip")) {
                Row(
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(imageVector = strip.icon, contentDescription = null, tint = strip.fg)
                    Text(
                        text = if (syncState == SyncState.OFFLINE_CACHE) {
                            "Offline — showing saved queue; booking needs internet"
                        } else strip.label,
                        style = MaterialTheme.typography.labelMedium,
                        color = strip.fg,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.weight(1f),
                    )
                    if (syncState == SyncState.OFFLINE_CACHE) {
                        TextButton(
                            onClick = viewModel::retryConnection,
                            modifier = Modifier.testTag("retry_offline_sync_button"),
                        ) {
                            Icon(Icons.Filled.Refresh, contentDescription = null)
                            Text("Retry")
                        }
                    }
                }
            }

            if (isBusy) {
                LinearProgressIndicator(modifier = Modifier.fillMaxWidth().testTag("global_busy_indicator"))
            }

            feedback?.let { banner ->
                Surface(
                    color = if (banner.isError) StatusUnavailableContainer else StatusInTownContainer,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).testTag("feedback_banner"),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = banner.message,
                            style = MaterialTheme.typography.bodyMedium,
                            color = if (banner.isError) StatusUnavailableRed else StatusInTownDarkGreen,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(onClick = viewModel::clearFeedback) { Text("OK") }
                    }
                }
            }

            when (val cState = clinicsState) {
                is UiState.Loading -> {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            CircularProgressIndicator()
                            Text("Connecting to $backendLabel live queue...", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
                is UiState.Error -> {
                    Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        Surface(color = StatusUnavailableContainer, shape = RoundedCornerShape(16.dp)) {
                            Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                                Text(text = cState.message, style = MaterialTheme.typography.bodyLarge, color = StatusUnavailableRed)
                                Button(onClick = viewModel::retryConnection, modifier = Modifier.testTag("retry_connection_button")) {
                                    Icon(Icons.Filled.Refresh, contentDescription = null)
                                    Text("  Retry Sync")
                                }
                            }
                        }
                    }
                }
                is UiState.Success -> {
                    val availabilityList = (availabilityState as? UiState.Success)?.data.orEmpty()
                    val doctorAvailabilityList = (doctorAvailabilityState as? UiState.Success)?.data.orEmpty()
                    val myBookings = (myAppointmentsState as? UiState.Success)?.data.orEmpty()
                    val staffBookings = (staffAppointmentsState as? UiState.Success)?.data.orEmpty()
                    val auditList = (auditLogsState as? UiState.Success)?.data.orEmpty()
                    val voiceAlertLogsList = (voiceAlertLogsState as? UiState.Success)?.data.orEmpty()
                    val patientDirectoryList = (patientDirectoryState as? UiState.Success)?.data.orEmpty()

                    when (activeRole) {
                        AppRole.PATIENT -> PatientBookingScreen(
                            selectedClinic = selectedClinic,
                            doctors = doctorProfiles.filter { it.active && !it.isRemoved },
                            doctorDirectoryLoading = doctorsState is UiState.Loading,
                            doctorDirectoryError = (doctorsState as? UiState.Error)?.message,
                            onRetryDoctorDirectory = viewModel::retryConnection,
                            selectedDateKey = selectedDateKey,
                            doctorAvailabilityPlans = doctorAvailabilityList,
                            availabilityPlans = availabilityList,
                            myAppointments = myBookings,
                            lastBookingOutcome = lastBookingOutcome,
                            isBusy = isBusy,
                            strings = strings,
                            onSelectDate = viewModel::selectDate,
                            onConfirmBooking = viewModel::confirmOnlineBooking,
                            onStartNewFamilyBooking = viewModel::startNewFamilyBooking,
                            onMarkUpiInitiated = viewModel::markUpiInitiated,
                            onCancelBooking = viewModel::cancelOwnBooking,
                            onNavigateToAdmin = { viewModel.selectRole(AppRole.ADMIN) },
                        )
                        AppRole.DOCTOR -> DoctorDashboardScreen(
                            clinic = selectedClinic,
                            currentUserId = currentUserId,
                            currentUserEmail = currentUserEmail,
                            hasAdminAccess = hasAdminAccess,
                            hasDoctorAccess = hasDoctorAccess,
                            doctors = doctorProfiles,
                            linkedDoctorProfile = linkedDoctorProfile,
                            selectedDateKey = selectedDateKey,
                            allStaffAppointments = staffBookings,
                            doctorAvailabilityPlans = doctorAvailabilityList,
                            isBusy = isBusy,
                            strings = strings,
                            onSelectDate = viewModel::selectDate,
                            onStartConsultation = viewModel::startConsultation,
                            onCompleteConsultation = viewModel::completeConsultation,
                            onUpdateSessionState = viewModel::updateSessionState,
                            onMarkAbsent = { c, a, doc -> viewModel.markAbsent(c, a, "DOCTOR", doc) },
                            onMarkAbsentReturned = { c, a -> viewModel.markAbsentReturned(c, a, "DOCTOR") },
                            onToggleEmergency = viewModel::toggleEmergency,
                            onUpdateDoctorLocation = viewModel::updateDoctorLocation,
                            onSaveDoctorAvailabilityPlan = viewModel::saveDoctorAvailabilityPlan,
                            onResetDoctorAvailabilityPlan = viewModel::resetDoctorAvailabilityPlan,
                            onNavigateToAdmin = { viewModel.selectRole(AppRole.ADMIN) },
                            onNotifyNextPatients = viewModel::notifyNextPatientsInQueue,
                            onSendManualVoiceAlert = viewModel::sendManualPatientVoiceAlert,
                        )
                        AppRole.RECEPTIONIST -> ReceptionistScreen(
                            clinic = selectedClinic,
                            currentUserId = currentUserId,
                            currentUserEmail = currentUserEmail,
                            hasReceptionAccess = hasReceptionAccess,
                            selectedDateKey = selectedDateKey,
                            allStaffAppointments = staffBookings,
                            doctorAvailabilityPlans = doctorAvailabilityList,
                            availabilityPlans = availabilityList,
                            auditLogs = auditList,
                            doctors = doctorProfiles,
                            isBusy = isBusy,
                            strings = strings,
                            onSelectDate = viewModel::selectDate,
                            onRegisterWalkIn = { clinic, date, name, mobile, village, own, method, verified, amt, oType, oReason, doctorId ->
                                viewModel.registerWalkIn(
                                    clinic, date, name, mobile, village, own, method, verified, amt, oType, oReason,
                                    doctorId = doctorId,
                                )
                            },
                            onVerifyArrivalAndPayment = viewModel::verifyArrivalAndPayment,
                            onReassignAppointment = viewModel::reassignAppointment,
                            onMarkAbsent = { c, a -> viewModel.markAbsent(c, a, "RECEPTIONIST") },
                            onMarkReturned = { c, a -> viewModel.markAbsentReturned(c, a, "RECEPTIONIST") },
                            onCloseDailyRegister = viewModel::closeDailyRegister,
                            onNavigateToAdmin = { viewModel.selectRole(AppRole.ADMIN) },
                        )
                        AppRole.ADMIN -> ClinicAdminScreen(
                            selectedClinic = selectedClinic,
                            currentUserId = currentUserId,
                            currentUserEmail = currentUserEmail,
                            hasAdminAccess = hasAdminAccess,
                            isBusy = isBusy,
                            strings = strings,
                            licenceDisplay = licenceDisplay,
                            onRefreshLicence = onRefreshLicence,
                            doctors = doctorProfiles,
                            doctorAvailabilityPlans = doctorAvailabilityList,
                            receptionists = receptionistProfiles,
                            appointments = staffBookings,
                            patientDirectory = patientDirectoryList,
                            voiceAlertLogs = voiceAlertLogsList,
                            onCreateClinic = { clinicName, townOrCity, doctorName, specialization, upiId, upiPayeeName, upiQrImageData, logoImageData, address, contactNumber, whatsappNumber, email, workingDays, workingHours, clinicInfo, minAdvanceInr, dailyCapacity, sundayClosed, doctorDesignation, doctorQualification ->
                                viewModel.createClinic(
                                    clinicName = clinicName,
                                    townOrCity = townOrCity,
                                    doctorName = doctorName,
                                    doctorSpecialization = specialization,
                                    upiId = upiId,
                                    upiPayeeName = upiPayeeName,
                                    upiQrImageData = upiQrImageData,
                                    logoImageData = logoImageData,
                                    address = address,
                                    contactNumber = contactNumber,
                                    whatsappNumber = whatsappNumber,
                                    email = email,
                                    workingDays = workingDays,
                                    workingHours = workingHours,
                                    clinicInfo = clinicInfo,
                                    minAdvanceInr = minAdvanceInr,
                                    dailyCapacity = dailyCapacity,
                                    sundayClosed = sundayClosed,
                                    doctorDesignation = doctorDesignation,
                                    doctorQualification = doctorQualification,
                                )
                            },
                            onUpdateClinic = viewModel::updateClinicSettings,
                            onSaveDoctor = { doctor -> selectedClinic?.let { viewModel.saveDoctor(it.id, doctor) } },
                            onSetDoctorActive = { doctorId, active -> selectedClinic?.let { viewModel.setDoctorActive(it.id, doctorId, active) } },
                            onRemoveDoctor = { doctorId -> selectedClinic?.let { viewModel.removeDoctor(it.id, doctorId) } },
                            onUpdateDoctorLocation = viewModel::updateDoctorLocation,
                            onSaveDoctorAvailabilityPlan = viewModel::saveDoctorAvailabilityPlan,
                            onResetDoctorAvailabilityPlan = viewModel::resetDoctorAvailabilityPlan,
                            onSaveReceptionist = { rec -> selectedClinic?.let { viewModel.saveReceptionist(it.id, rec) } },
                            onSetReceptionistActive = { recId, active -> selectedClinic?.let { viewModel.setReceptionistActive(it.id, recId, active) } },
                            onReassignAppointment = { appointment, doctorId, date, reason ->
                                selectedClinic?.let { viewModel.reassignAppointment(it, appointment, doctorId, date, reason) }
                            },
                            onUpdateClinicDrive = viewModel::updateClinicDrive,
                            onPerformDriveBackup = viewModel::performDriveBackup,
                            onListClinicDriveBackups = viewModel::listClinicDriveBackups,
                            onValidateDriveRestoreFile = viewModel::validateDriveRestoreFile,
                            onConfirmDriveBackupRestore = viewModel::confirmDriveBackupRestore,
                            onUpdateWhatsAppSettings = viewModel::updateWhatsAppSettings,
                            onUpdateVoiceAlerts = viewModel::updateVoiceAlerts,
                            onSelectTheme = { clinic, themeId ->
                                viewModel.updateClinicTheme(clinic, themeId)
                            },
                            onSendCampaign = viewModel::sendCampaign,
                        )
                    }
                }
            }
        }
    }
}

private data class SyncStripStyle(
    val bg: Color,
    val fg: Color,
    val icon: ImageVector,
    val label: String,
)
