package com.example.data

import com.example.domain.Appointment
import com.example.domain.AuditLog
import com.example.domain.AvailabilityPlan
import com.example.domain.AvailabilityStatus
import com.example.domain.BookingOutcome
import com.example.domain.BookingSource
import com.example.domain.Clinic
import com.example.domain.ConsultationStatus
import com.example.domain.DoctorAvailabilityPlan
import com.example.domain.DoctorLocationStatus
import com.example.domain.DoctorProfile
import com.example.domain.MobileOwnership
import com.example.domain.OverrideType
import com.example.domain.PatientProfileRecord
import com.example.domain.PaymentMethod
import com.example.domain.PaymentStatus
import com.example.domain.QueueBusinessRules
import com.example.domain.QueueStatus
import com.example.domain.ReceptionistProfile
import com.example.domain.SnapshotData
import com.example.domain.VoiceAlertLogRecord
import com.example.util.DriveBackupFileItem
import com.example.util.DriveBackupResult
import com.example.util.DriveRestoreValidation
import com.example.util.GoogleDriveService
import com.google.firebase.Timestamp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.TimeUnit

class CloudflareClinicDataSource(
    private val cf: CloudflareRepository,
    private val okHttpClient: OkHttpClient = defaultOkHttpClient(),
) : ClinicDataSource {

    private val refreshBus = MutableSharedFlow<Unit>(extraBufferCapacity = 16)

    private fun triggerRefresh() {
        refreshBus.tryEmit(Unit)
    }

    override suspend fun isPlatformAdmin(uid: String, email: String): Boolean {
        if (email.trim().equals("ezygames1234@gmail.com", ignoreCase = true)) return true
        val role = cf.currentUserRole.orEmpty().uppercase(Locale.US)
        if (role == "PLATFORM_ADMIN") return true
        return runCatching {
            val me = cf.getCurrentUser().optJSONObject("user")
            me?.optString("role").orEmpty().equals("PLATFORM_ADMIN", ignoreCase = true)
        }.getOrDefault(false)
    }

    override fun observeActiveClinicsWithMetadata(): Flow<SnapshotData<List<Clinic>>> = flow {
        suspend fun fetchClinics(): SnapshotData<List<Clinic>> {
            val arr = cf.listClinics()
            val items = (0 until arr.length()).mapNotNull { idx ->
                arr.optJSONObject(idx)?.let(::mapClinic)
            }.filter { it.active }.sortedBy { it.clinicName.lowercase() }
            return SnapshotData(items = items, isFromCache = false, hasPendingWrites = false)
        }
        emit(fetchClinics())
        emitAll(
            refreshBus.map { fetchClinics() }
        )
    }

    override fun observeActiveClinics(): Flow<List<Clinic>> =
        observeActiveClinicsWithMetadata().map { it.items }

    private fun observeClinicState(clinicId: String, includeLiveWs: Boolean = true): Flow<JSONObject> = callbackFlow {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        var currentSocket: WebSocket? = null
        var stopped = false

        suspend fun loadAndSend() {
            val today = QueueBusinessRules.todayIstDateKey()
            val state = cf.getClinicState(clinicId, today)
            trySend(state)
        }

        val initialLoaded = runCatching { loadAndSend() }
        if (initialLoaded.isFailure) {
            close(initialLoaded.exceptionOrNull())
            return@callbackFlow
        }

        val busJob = scope.launch {
            refreshBus.collect {
                runCatching { loadAndSend() }
            }
        }

        val wsJob = if (includeLiveWs) {
            scope.launch {
                var backoffMs = 3_000L
                while (!stopped && currentCoroutineContext().isActive) {
                    val token = cf.accessToken
                    if (token.isNullOrBlank()) {
                        delay(15_000L)
                        runCatching { loadAndSend() }
                        continue
                    }
                    val wsUrl = cf.getWebSocketEndpoint(clinicId, "", QueueBusinessRules.todayIstDateKey())
                    val req = Request.Builder()
                        .url(wsUrl)
                        .addHeader("Sec-WebSocket-Protocol", "bearer.$token")
                        .build()

                    val done = kotlinx.coroutines.CompletableDeferred<Boolean>()
                    val ws = okHttpClient.newWebSocket(req, object : WebSocketListener() {
                        override fun onOpen(webSocket: WebSocket, response: Response) {
                            backoffMs = 3_000L
                        }

                        override fun onMessage(webSocket: WebSocket, text: String) {
                            val parsed = runCatching { JSONObject(text) }.getOrNull() ?: return
                            val type = parsed.optString("type")
                            val error = parsed.optString("error")
                            if (type == "ERROR" && error == "TOKEN_EXPIRED") {
                                scope.launch {
                                    val refreshed = cf.refreshTokensInternal(token)
                                    val fresh = cf.accessToken
                                    if (refreshed && !fresh.isNullOrBlank()) {
                                        webSocket.send(
                                            JSONObject()
                                                .put("type", "REAUTHENTICATE")
                                                .put("accessToken", fresh)
                                                .toString()
                                        )
                                    }
                                }
                                return
                            }
                            if (type.isNotBlank() && type != "PONG" && type != "REAUTHENTICATED" && type != "SNAPSHOT") {
                                scope.launch { runCatching { loadAndSend() } }
                            }
                        }

                        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                            done.complete(true)
                        }

                        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                            done.complete(code == 4001)
                        }
                    })
                    currentSocket = ws
                    val heartbeatJob = scope.launch {
                        while (!done.isCompleted && !stopped) {
                            delay(25_000L)
                            ws.send("PING")
                        }
                    }
                    val tokenExpired = done.await()
                    heartbeatJob.cancel()
                    if (tokenExpired && !stopped) {
                        cf.refreshTokensInternal(token)
                    }
                    if (!stopped) {
                        delay(backoffMs)
                        backoffMs = (backoffMs * 2).coerceAtMost(30_000L)
                        runCatching { loadAndSend() }
                    }
                }
            }
        } else {
            null
        }

        awaitClose {
            stopped = true
            busJob.cancel()
            wsJob?.cancel()
            currentSocket?.close(1000, "Unsubscribed")
        }
    }

    override fun observeVoiceAlertLogs(clinicId: String): Flow<List<VoiceAlertLogRecord>> =
        observeClinicState(clinicId, includeLiveWs = false).map { state ->
            val arr = state.optJSONArray("voiceAlertLogs") ?: JSONArray()
            (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(::mapVoiceAlert) }
                .sortedByDescending { it.timestamp }
        }

    override fun observePatientDirectory(clinicId: String): Flow<List<PatientProfileRecord>> =
        observeClinicState(clinicId, includeLiveWs = false).map { state ->
            val arr = state.optJSONArray("patientDirectory") ?: JSONArray()
            (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(::mapPatientProfile) }
                .sortedBy { it.name.lowercase() }
        }

    override fun observeAvailability(clinicId: String): Flow<List<AvailabilityPlan>> =
        observeClinicState(clinicId).map { state ->
            val arr = state.optJSONArray("clinicAvailability") ?: JSONArray()
            (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(::mapClinicAvailability) }
                .sortedBy { it.dateKey }
        }

    override fun observeDoctorAvailability(clinicId: String): Flow<List<DoctorAvailabilityPlan>> =
        observeClinicState(clinicId).map { state ->
            val arr = state.optJSONArray("doctorAvailability") ?: JSONArray()
            (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(::mapDoctorAvailability) }
                .sortedWith(compareBy<DoctorAvailabilityPlan> { it.dateKey }.thenBy { it.doctorId })
        }

    override fun observeMyAppointments(clinicId: String, userId: String): Flow<List<Appointment>> = flow {
        suspend fun fetchMine(): List<Appointment> {
            val arr = cf.getMyAppointments()
            return (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(::mapAppointment) }
                .filter { it.clinicId == clinicId }
                .sortedWith(compareByDescending<Appointment> { it.operatingDate }.thenBy { it.queueNumber })
        }
        emit(fetchMine())
        emitAll(refreshBus.map { fetchMine() })
    }

    override fun observeClinicAppointmentsForStaff(clinicId: String, staffUid: String): Flow<List<Appointment>> =
        observeClinicState(clinicId).map { state ->
            val arr = state.optJSONArray("staffAppointments") ?: JSONArray()
            (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(::mapAppointment) }
                .sortedWith(compareBy<Appointment> { it.operatingDate }.thenBy { it.queueNumber })
        }

    override fun observeClinicAppointmentsForDoctor(clinicId: String, doctorUid: String): Flow<List<Appointment>> =
        observeClinicState(clinicId).map { state ->
            val arr = state.optJSONArray("staffAppointments") ?: JSONArray()
            (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(::mapAppointment) }
                .filter { it.doctorUid.isBlank() || it.doctorUid == doctorUid }
                .sortedWith(compareBy<Appointment> { it.operatingDate }.thenBy { it.queueNumber })
        }

    override fun observeDoctors(clinicId: String, staffAccess: Boolean): Flow<List<DoctorProfile>> =
        observeClinicState(clinicId).map { state ->
            val arr = state.optJSONArray("doctors") ?: JSONArray()
            val list = (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(::mapDoctor) }
            val filtered = if (staffAccess) list else list.filter { it.active && !it.isRemoved }
            QueueBusinessRules.sortDoctorsWithDoctor1First(filtered)
        }

    override fun observeReceptionists(clinicId: String): Flow<List<ReceptionistProfile>> =
        observeClinicState(clinicId, includeLiveWs = false).map { state ->
            val arr = state.optJSONArray("receptionists") ?: JSONArray()
            (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(::mapReceptionist) }
                .sortedBy { it.name.lowercase() }
        }

    override fun observeAuditLogs(clinicId: String, staffUid: String): Flow<List<AuditLog>> =
        observeClinicState(clinicId, includeLiveWs = false).map { state ->
            val arr = state.optJSONArray("auditLogs") ?: JSONArray()
            (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(::mapAuditLog) }
                .sortedByDescending { it.createdAt?.seconds ?: 0L }
        }

    // --- MUTATIONS ---

    private suspend fun <T> runCfMutation(block: suspend () -> T): Result<T> {
        return try {
            val value = block()
            triggerRefresh()
            Result.success(value)
        } catch (ce: CancellationException) {
            throw ce
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    override suspend fun saveDoctor(clinicId: String, doctor: DoctorProfile): Result<String> = runCfMutation {
        val body = JSONObject()
            .put("id", doctor.id)
            .put("doctorId", doctor.doctorId)
            .put("uid", doctor.uid)
            .put("email", doctor.email)
            .put("name", doctor.name.trim())
            .put("designation", doctor.designation.trim())
            .put("specialization", doctor.specialization.trim())
            .put("qualification", doctor.qualification.trim())
            .put("contactNumber", doctor.contactNumber.trim())
            .put("photoImageData", doctor.photoImageData)
            .put("description", doctor.description.trim())
            .put("active", doctor.active)
            .put("workingDays", JSONArray(doctor.workingDays))
            .put("startTime", doctor.startTime)
            .put("endTime", doctor.endTime)
            .put("currentLocationStatus", doctor.currentLocationStatus)
            .put("consultationStatus", doctor.consultationStatus)
            .put("extendedHoursNote", doctor.extendedHoursNote)
        val res = cf.saveDoctor(clinicId, body)
        res.optJSONObject("doctor")?.optString("id").orEmpty().ifBlank { res.optString("id", doctor.id) }
    }

    override suspend fun setDoctorActive(clinicId: String, doctorId: String, active: Boolean): Result<Unit> = runCfMutation {
        cf.setDoctorActive(clinicId, doctorId, active)
        Unit
    }

    override suspend fun removeDoctor(clinicId: String, doctorId: String): Result<Unit> = runCfMutation {
        cf.removeDoctor(clinicId, doctorId)
        Unit
    }

    override suspend fun saveReceptionist(clinicId: String, receptionist: ReceptionistProfile): Result<String> = runCfMutation {
        val body = JSONObject()
            .put("id", receptionist.id)
            .put("receptionistId", receptionist.receptionistId)
            .put("uid", receptionist.uid)
            .put("name", receptionist.name.trim())
            .put("email", receptionist.email.trim().lowercase())
            .put("contactNumber", receptionist.contactNumber.trim())
            .put("active", receptionist.active)
        val res = cf.saveReceptionist(clinicId, body)
        res.optJSONObject("receptionist")?.optString("id").orEmpty().ifBlank { res.optString("id", receptionist.id) }
    }

    override suspend fun setReceptionistActive(clinicId: String, receptionistId: String, active: Boolean): Result<Unit> = runCfMutation {
        cf.setReceptionistActive(clinicId, receptionistId, active)
        Unit
    }

    override suspend fun createClinic(
        clinicName: String,
        townOrCity: String,
        doctorName: String,
        doctorSpecialization: String,
        upiId: String,
        upiPayeeName: String,
        upiQrImageData: String,
        logoImageData: String,
        address: String,
        contactNumber: String,
        whatsappNumber: String,
        email: String,
        workingDays: List<Int>,
        workingHours: String,
        clinicInfo: String,
        minAdvanceInr: Long,
        dailyCapacity: Long,
        sundayClosed: Boolean,
        doctorDesignation: String,
        doctorQualification: String,
        linkOwnerAsDoctor: Boolean,
    ): Result<String> = runCfMutation {
        val body = JSONObject()
            .put("clinicName", clinicName.trim())
            .put("townOrCity", townOrCity.trim())
            .put("doctorName", doctorName.trim())
            .put("doctorSpecialization", doctorSpecialization.trim())
            .put("upiId", upiId.trim())
            .put("upiPayeeName", upiPayeeName.trim())
            .put("upiQrImageData", upiQrImageData)
            .put("logoImageData", logoImageData)
            .put("address", address.trim())
            .put("contactNumber", contactNumber.trim())
            .put("whatsappNumber", whatsappNumber.trim())
            .put("email", email.trim())
            .put("workingDays", JSONArray(workingDays))
            .put("workingHours", workingHours.trim())
            .put("clinicInfo", clinicInfo.trim())
            .put("minAdvanceInr", minAdvanceInr)
            .put("dailyCapacity", dailyCapacity)
            .put("sundayClosed", sundayClosed)
            .put("doctorDesignation", doctorDesignation.trim())
            .put("doctorQualification", doctorQualification.trim())
            .put("linkOwnerAsDoctor", linkOwnerAsDoctor)
        val res = cf.createClinic(body)
        res.optJSONObject("clinic")?.optString("id").orEmpty().ifBlank { res.optString("id") }
    }

    override suspend fun updateClinicSettings(
        clinicId: String,
        clinicName: String,
        townOrCity: String,
        doctorName: String,
        doctorSpecialization: String,
        upiId: String,
        upiPayeeName: String,
        upiQrImageData: String,
        logoImageData: String,
        address: String,
        contactNumber: String,
        whatsappNumber: String,
        email: String,
        workingDays: List<Int>,
        workingHours: String,
        clinicInfo: String,
        minAdvanceInr: Long,
        dailyCapacity: Long,
        sundayClosed: Boolean,
        extraStaffUids: List<String>,
        extraDoctorUids: List<String>,
        extraReceptionistUids: List<String>,
        ownerUid: String,
    ): Result<Unit> = runCfMutation {
        val body = JSONObject()
            .put("clinicName", clinicName.trim())
            .put("townOrCity", townOrCity.trim())
            .put("doctorName", doctorName.trim())
            .put("doctorSpecialization", doctorSpecialization.trim())
            .put("upiId", upiId.trim())
            .put("upiPayeeName", upiPayeeName.trim())
            .put("upiQrImageData", upiQrImageData)
            .put("logoImageData", logoImageData)
            .put("address", address.trim())
            .put("contactNumber", contactNumber.trim())
            .put("whatsappNumber", whatsappNumber.trim())
            .put("email", email.trim())
            .put("workingDays", JSONArray(workingDays))
            .put("workingHours", workingHours.trim())
            .put("clinicInfo", clinicInfo.trim())
            .put("minAdvanceInr", minAdvanceInr)
            .put("dailyCapacity", dailyCapacity)
            .put("sundayClosed", sundayClosed)
            .put("extraStaffUids", JSONArray(extraStaffUids))
            .put("extraDoctorUids", JSONArray(extraDoctorUids))
            .put("extraReceptionistUids", JSONArray(extraReceptionistUids))
        cf.updateClinic(clinicId, body)
        Unit
    }

    override suspend fun updateClinicThemeSettings(clinicId: String, themeId: String): Result<Unit> = runCfMutation {
        cf.updateClinic(clinicId, JSONObject().put("themeId", themeId))
        Unit
    }

    override suspend fun updateClinicDriveSettings(
        clinicId: String,
        connected: Boolean,
        email: String,
        folderName: String,
        autoBackup: Boolean,
    ): Result<Unit> = runCfMutation {
        val body = JSONObject()
            .put("driveConnected", connected)
            .put("driveAccountEmail", email.trim())
            .put("driveFolderName", folderName.trim())
            .put("autoBackupEnabled", autoBackup)
        if (!connected) body.put("driveLastBackupAt", "")
        cf.updateClinic(clinicId, body)
        Unit
    }

    override suspend fun updateWhatsAppSettings(clinicId: String, enabled: Boolean, apiKey: String): Result<Unit> = runCfMutation {
        cf.updateClinic(
            clinicId,
            JSONObject().put("whatsappEnabled", enabled).put("whatsappApiKey", apiKey)
        )
        Unit
    }

    override suspend fun updateVoiceAlertsSettings(clinicId: String, enabled: Boolean): Result<Unit> = runCfMutation {
        cf.updateClinic(clinicId, JSONObject().put("voiceAlertsEnabled", enabled))
        Unit
    }

    override suspend fun sendCampaign(clinicId: String, type: String, title: String, message: String): Result<String> = runCfMutation {
        val body = JSONObject()
            .put("campaignType", type)
            .put("title", title)
            .put("messageText", message)
        val res = cf.sendCampaign(clinicId, body)
        res.optJSONObject("campaign")?.optString("id").orEmpty().ifBlank { res.optString("id") }
    }

    override suspend fun upsertPatientFcmToken(
        clinicId: String,
        fcmToken: String,
        notificationsPermitted: Boolean,
    ): Result<Unit> {
        // Cloudflare mode delivers live patient notifications directly over Worker WebSockets
        return Result.success(Unit)
    }

    override suspend fun notifyNextPatientsInQueue(
        clinic: Clinic,
        doctor: DoctorProfile?,
        currentApptId: String,
        appointments: List<Appointment>,
    ): Result<List<VoiceAlertLogRecord>> = runCfMutation {
        if (!clinic.voiceAlertsEnabled) return@runCfMutation emptyList()
        val queueEventId = "turn_${doctor?.id?.ifBlank { "clinic" } ?: "clinic"}_${currentApptId.ifBlank { "next" }}"
        val waiting = appointments.filter { appt ->
            appt.id != currentApptId &&
                appt.queueStatusEnum() == QueueStatus.WAITING &&
                (doctor == null || appt.doctorId.isBlank() || appt.doctorId == doctor.id)
        }
        val nextTwo = QueueBusinessRules.findNextTwoEligiblePatients(waiting)
            .filter { it.voiceAlertEventId != queueEventId }
        if (nextTwo.isEmpty()) return@runCfMutation emptyList()

        val targets = JSONArray()
        nextTwo.forEachIndexed { idx, appt ->
            targets.put(
                JSONObject()
                    .put("appointmentId", appt.id)
                    .put("queuePosition", idx + 1)
            )
        }
        val payload = JSONObject()
            .put("doctorId", doctor?.id.orEmpty())
            .put("queueEventId", queueEventId)
            .put("targets", targets)
        val res = cf.dispatchVoiceAlerts(clinic.id, payload)
        val arr = res.optJSONArray("results") ?: JSONArray()
        (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(::mapVoiceAlert) }
    }

    override suspend fun sendManualPatientVoiceAlert(
        clinic: Clinic,
        appointment: Appointment,
        doctor: DoctorProfile?,
    ): Result<VoiceAlertLogRecord> = runCfMutation {
        val queueEventId = "manual_${appointment.id}_${System.currentTimeMillis() / 1000L}"
        val targets = JSONArray().put(
            JSONObject().put("appointmentId", appointment.id).put("queuePosition", 1)
        )
        val payload = JSONObject()
            .put("doctorId", doctor?.id ?: appointment.doctorId)
            .put("queueEventId", queueEventId)
            .put("targets", targets)
        val res = cf.dispatchVoiceAlerts(clinic.id, payload)
        val first = (res.optJSONArray("results") ?: JSONArray()).optJSONObject(0)
            ?: throw IllegalStateException("Voice alert dispatch did not return a log record.")
        mapVoiceAlert(first)
    }

    override suspend fun performDriveBackup(
        clinic: Clinic,
        appointments: List<Appointment>,
        patientRecords: List<PatientProfileRecord>,
        accessToken: String,
    ): Result<DriveBackupResult> = runCfMutation {
        require(accessToken.isNotBlank()) { "Connect Google Drive before running a backup." }
        val hierarchy = GoogleDriveService.setupClinicFolderHierarchy(accessToken, clinic.clinicName).getOrThrow()
        val backupJson = GoogleDriveService.generatePatientDirectoryBackupJson(clinic, patientRecords, appointments)
        val backupCsv = GoogleDriveService.generatePatientDirectoryCsv(patientRecords)
        val apptsCsv = GoogleDriveService.generateAppointmentsSummaryCsv(clinic, appointments)
        val villageCsv = GoogleDriveService.generateVillageWiseReportCsv(patientRecords)
        val timestampTag = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
        val jsonFileName = "Patient_Directory_Backup_${timestampTag}.json"
        val jsonUpload = GoogleDriveService.uploadFile(
            accessToken, hierarchy.backupsFolderId, jsonFileName, "application/json", backupJson.toByteArray(Charsets.UTF_8)
        ).getOrThrow()
        GoogleDriveService.uploadFile(
            accessToken, hierarchy.dataExportsFolderId, jsonFileName, "application/json", backupJson.toByteArray(Charsets.UTF_8)
        )
        GoogleDriveService.uploadFile(
            accessToken, hierarchy.backupsFolderId, "Patient_Directory_${timestampTag}.csv", "text/csv", backupCsv.toByteArray(Charsets.UTF_8)
        )
        GoogleDriveService.uploadFile(
            accessToken, hierarchy.appointmentReportsFolderId, "Appointment_Summary_${timestampTag}.csv", "text/csv", apptsCsv.toByteArray(Charsets.UTF_8)
        )
        GoogleDriveService.uploadFile(
            accessToken, hierarchy.villageReportsFolderId, "Village_Distribution_${timestampTag}.csv", "text/csv", villageCsv.toByteArray(Charsets.UTF_8)
        )
        val nowDisplay = SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.US).format(Date())
        cf.updateClinic(
            clinic.id,
            JSONObject()
                .put("driveConnected", true)
                .put("driveFolderName", hierarchy.rootFolderName)
                .put("driveLastBackupAt", nowDisplay)
        )
        DriveBackupResult(
            fileId = jsonUpload.id,
            fileName = jsonUpload.name,
            timestamp = nowDisplay,
            viewLink = jsonUpload.webViewLink,
            patientCount = patientRecords.size,
            appointmentCount = appointments.size,
        )
    }

    override suspend fun listClinicDriveBackups(clinic: Clinic, accessToken: String): Result<List<DriveBackupFileItem>> =
        runCfMutation {
            require(accessToken.isNotBlank()) { "Connect Google Drive first." }
            val hierarchy = GoogleDriveService.setupClinicFolderHierarchy(accessToken, clinic.clinicName).getOrThrow()
            val files = GoogleDriveService.listFolderFiles(accessToken, hierarchy.backupsFolderId).getOrThrow()
            files.filter { it.name.endsWith(".json", ignoreCase = true) || it.mimeType.contains("json") }
        }

    override suspend fun downloadAndValidateDriveBackup(
        clinic: Clinic,
        fileId: String,
        accessToken: String,
    ): Result<DriveRestoreValidation> = runCfMutation {
        require(accessToken.isNotBlank()) { "Connect Google Drive first." }
        val rawJson = GoogleDriveService.downloadFileText(accessToken, fileId).getOrThrow()
        val validation = GoogleDriveService.validateBackupJson(rawJson)
        if (!validation.isValid) {
            throw IllegalStateException(validation.errorMessage ?: "Invalid backup JSON.")
        }
        if (validation.clinicId != clinic.id) {
            throw IllegalStateException("Clinic isolation check failed: backup belongs to '${validation.clinicId}'.")
        }
        validation
    }

    override suspend fun restoreClinicBackupFromValidation(
        clinic: Clinic,
        validation: DriveRestoreValidation,
    ): Result<Int> = runCfMutation {
        require(validation.isValid && validation.clinicId == clinic.id) {
            "Backup does not belong to clinic ${clinic.id}."
        }
        val patientsArr = JSONObject(validation.rawJson).optJSONArray("patients") ?: JSONArray()
        val res = cf.restorePatients(clinic.id, patientsArr)
        res.optInt("restoredCount", 0)
    }

    override suspend fun bookOnlineAppointment(
        clinic: Clinic,
        doctor: DoctorProfile,
        operatingDate: String,
        patientName: String,
        mobileNumber: String,
        villageOrTown: String,
        mobileOwnership: MobileOwnership,
        upiAlreadyOpened: Boolean,
    ): Result<BookingOutcome> = runCfMutation {
        val payload = JSONObject()
            .put("clinicId", clinic.id)
            .put("doctorId", doctor.id)
            .put("operatingDate", operatingDate)
            .put("patientName", patientName.trim())
            .put("mobileNumber", QueueBusinessRules.normalizeMobile(mobileNumber))
            .put("villageOrTown", villageOrTown.trim())
            .put("mobileOwnership", mobileOwnership.name)
            .put("requestId", UUID.randomUUID().toString())
        val result = cf.bookOnline(payload)
        val appointment = Appointment(
            id = result.optString("appointmentId"),
            clinicId = clinic.id,
            bookedByUid = cf.currentUserUid.orEmpty(),
            operatingDate = operatingDate,
            queueNumber = result.optLong("queueNumber"),
            queueLabel = result.optString("queueLabel"),
            bookingRef = result.optString("bookingRef"),
            doctorId = doctor.id,
            doctorUid = doctor.uid,
            doctorName = result.optString("doctorName").ifBlank { doctor.name },
            doctorSpecialization = result.optString("doctorSpecialization").ifBlank { doctor.specialization },
            bookingSource = BookingSource.ONLINE.name,
            patientName = patientName.trim(),
            mobileNumber = QueueBusinessRules.normalizeMobile(mobileNumber),
            villageOrTown = villageOrTown.trim(),
            mobileOwnership = mobileOwnership.name,
            queueStatus = QueueStatus.WAITING.name,
            paymentStatus = PaymentStatus.PENDING.name,
            paymentMethod = PaymentMethod.NONE.name,
        )
        BookingOutcome(appointment = appointment, reusedExisting = result.optBoolean("reused", false))
    }

    override suspend fun registerWalkInAppointment(
        clinicId: String,
        operatingDate: String,
        patientName: String,
        mobileNumber: String,
        villageOrTown: String,
        mobileOwnership: MobileOwnership,
        paymentMethod: PaymentMethod,
        paymentVerifiedNow: Boolean,
        paidAmountInr: Long,
        overrideType: OverrideType,
        overrideReason: String,
        doctorId: String,
    ): Result<BookingOutcome> = runCfMutation {
        val normalizedMobile = QueueBusinessRules.normalizeMobile(mobileNumber)
        val payload = JSONObject()
            .put("clinicId", clinicId)
            .put("doctorId", doctorId)
            .put("operatingDate", operatingDate)
            .put("patientName", patientName.trim())
            .put("mobileNumber", normalizedMobile)
            .put("villageOrTown", villageOrTown.trim())
            .put("mobileOwnership", mobileOwnership.name)
            .put("paymentVerifiedNow", paymentVerifiedNow)
            .put("paymentMethod", if (paymentVerifiedNow) paymentMethod.name else PaymentMethod.NONE.name)
            .put("paidAmountInr", if (paymentVerifiedNow) paidAmountInr else 0L)
            .put("overrideType", overrideType.name)
            .put("overrideReason", overrideReason.trim())
        val result = cf.bookWalkIn(payload)
        val appointment = Appointment(
            id = result.optString("appointmentId"),
            clinicId = clinicId,
            bookedByUid = cf.currentUserUid.orEmpty(),
            operatingDate = result.optString("operatingDate", operatingDate),
            queueNumber = result.optLong("queueNumber"),
            queueLabel = result.optString("queueLabel"),
            bookingRef = result.optString("bookingRef"),
            doctorId = result.optString("doctorId", doctorId),
            doctorUid = result.optString("doctorUid"),
            doctorName = result.optString("doctorName"),
            doctorSpecialization = result.optString("doctorSpecialization"),
            bookingSource = result.optString("bookingSource", BookingSource.WALK_IN.name),
            patientName = patientName.trim(),
            mobileNumber = normalizedMobile,
            villageOrTown = villageOrTown.trim(),
            mobileOwnership = mobileOwnership.name,
            queueStatus = result.optString("queueStatus", QueueStatus.WAITING.name),
            paymentStatus = result.optString("paymentStatus", PaymentStatus.PENDING.name),
            paymentMethod = result.optString("paymentMethod", PaymentMethod.NONE.name),
            paidAmountInr = result.optLong("paidAmountInr", if (paymentVerifiedNow) paidAmountInr else 0L),
            arrived = result.optBoolean("arrived", true),
            overrideUsed = result.optBoolean("overrideUsed", overrideType != OverrideType.NONE),
            overrideType = result.optString("overrideType", overrideType.name),
            overrideReason = result.optString("overrideReason", overrideReason.trim()),
        )
        BookingOutcome(appointment = appointment, reusedExisting = result.optBoolean("reused", false))
    }

    override suspend fun reassignAppointment(
        clinicId: String,
        appointmentId: String,
        doctorId: String,
        operatingDate: String,
        reason: String,
    ): Result<String> = runCfMutation {
        val payload = JSONObject()
            .put("clinicId", clinicId)
            .put("appointmentId", appointmentId)
            .put("doctorId", doctorId)
            .put("operatingDate", operatingDate)
            .put("reason", reason.trim())
            .put("requestId", UUID.randomUUID().toString())
        val reassignment = cf.reassignAppointment(payload)
        reassignment.optString("queueLabel").ifBlank {
            "Reassigned to ${reassignment.optString("doctorName")} on ${reassignment.optString("operatingDate")}"
        }
    }

    override suspend fun markUpiPaymentInitiated(clinicId: String, appointmentId: String): Result<Unit> = runCfMutation {
        cf.markUpiInitiated(clinicId, appointmentId)
        Unit
    }

    override suspend fun cancelOwnAppointment(clinicId: String, appointmentId: String): Result<Unit> = runCfMutation {
        cf.cancelAppointment(clinicId, appointmentId)
        Unit
    }

    override suspend fun recordDailyRegisterClosure(
        clinic: Clinic,
        operatingDate: String,
        appointments: List<Appointment>,
    ): Result<Unit> = runCfMutation {
        cf.closeDailyRegister(clinic.id, operatingDate)
        Unit
    }

    override suspend fun verifyArrivalAndPayment(
        clinic: Clinic,
        appointment: Appointment,
        markArrived: Boolean,
        paymentStatus: PaymentStatus,
        paymentMethod: PaymentMethod,
        paidAmountInr: Long,
        refundedAmountInr: Long,
        paymentReference: String,
    ): Result<Unit> = runCfMutation {
        val body = JSONObject()
            .put("clinicId", clinic.id)
            .put("appointmentId", appointment.id)
            .put("markArrived", markArrived)
            .put("paymentStatus", paymentStatus.name)
            .put("paymentMethod", paymentMethod.name)
            .put("paidAmountInr", paidAmountInr.coerceIn(0L, 50_000L))
            .put("refundedAmountInr", refundedAmountInr.coerceIn(0L, 50_000L))
            .put("paymentReference", paymentReference.trim())
        cf.verifyPayment(body)
        Unit
    }

    override suspend fun startConsultationForPatient(
        clinic: Clinic,
        appointment: Appointment,
        previousInChamber: Appointment?,
        doctor: DoctorProfile?,
    ): Result<Unit> = runCfMutation {
        val body = JSONObject()
            .put("clinicId", clinic.id)
            .put("doctorId", doctor?.id ?: appointment.doctorId)
            .put("operatingDate", appointment.operatingDate)
            .put("appointmentId", appointment.id)
            .put("previousAppointmentId", previousInChamber?.id.orEmpty())
        cf.startConsultation(body)
        Unit
    }

    override suspend fun completeCurrentConsultation(
        clinic: Clinic,
        appointment: Appointment,
        doctor: DoctorProfile?,
    ): Result<Unit> = runCfMutation {
        val body = JSONObject()
            .put("clinicId", clinic.id)
            .put("doctorId", doctor?.id ?: appointment.doctorId)
            .put("operatingDate", appointment.operatingDate)
            .put("appointmentId", appointment.id)
        cf.completeConsultation(body)
        Unit
    }

    override suspend fun updateConsultationSessionState(
        clinic: Clinic,
        newStatus: ConsultationStatus,
        operatingDate: String,
        extendedNote: String?,
        doctor: DoctorProfile?,
    ): Result<Unit> = runCfMutation {
        val body = JSONObject()
            .put("clinicId", clinic.id)
            .put("doctorId", doctor?.id.orEmpty())
            .put("operatingDate", operatingDate)
            .put("consultationStatus", newStatus.name)
            .put("extendedHoursNote", extendedNote.orEmpty())
        cf.updateSessionState(body)
        Unit
    }

    override suspend fun markPatientAbsent(
        clinic: Clinic,
        appointment: Appointment,
        actorRole: String,
        doctor: DoctorProfile?,
    ): Result<Unit> = runCfMutation {
        val body = JSONObject()
            .put("clinicId", clinic.id)
            .put("doctorId", doctor?.id ?: appointment.doctorId)
            .put("operatingDate", appointment.operatingDate)
            .put("appointmentId", appointment.id)
            .put("actorRole", actorRole)
        cf.markAbsent(body)
        Unit
    }

    override suspend fun markAbsentPatientReturned(
        clinic: Clinic,
        appointment: Appointment,
        actorRole: String,
    ): Result<Unit> = runCfMutation {
        val body = JSONObject()
            .put("clinicId", clinic.id)
            .put("doctorId", appointment.doctorId)
            .put("operatingDate", appointment.operatingDate)
            .put("appointmentId", appointment.id)
            .put("actorRole", actorRole)
        cf.markAbsentReturned(body)
        Unit
    }

    override suspend fun toggleEmergencyPriority(clinic: Clinic, appointment: Appointment): Result<Unit> = runCfMutation {
        val body = JSONObject()
            .put("clinicId", clinic.id)
            .put("doctorId", appointment.doctorId)
            .put("operatingDate", appointment.operatingDate)
            .put("appointmentId", appointment.id)
        cf.toggleEmergency(body)
        Unit
    }

    override suspend fun updateDoctorCurrentLocation(
        clinic: Clinic,
        locationStatus: DoctorLocationStatus,
        doctor: DoctorProfile?,
    ): Result<Unit> = runCfMutation {
        val targetDocId = doctor?.id?.takeIf { it.isNotBlank() && it != "legacy-primary" } ?: "DR001"
        cf.updateDoctorLocation(clinic.id, targetDocId, locationStatus.name)
        Unit
    }

    override suspend fun saveDoctorAvailabilityPlanRange(
        clinic: Clinic,
        doctor: DoctorProfile,
        startDateKey: String,
        endDateKey: String,
        status: AvailabilityStatus,
        returnDateKey: String,
        note: String,
    ): Result<Int> = runCfMutation {
        val dates = QueueBusinessRules.expandDateRange(startDateKey, endDateKey)
        require(dates.isNotEmpty()) { "Choose valid start and end dates (YYYY-MM-DD, end >= start)." }
        val payload = JSONObject()
            .put("dateKeys", JSONArray(dates))
            .put("status", status.name)
            .put("returnDate", returnDateKey.trim())
            .put("note", note.trim())
        val res = cf.saveDoctorAvailability(clinic.id, doctor.id, payload)
        res.optInt("savedCount", dates.size)
    }

    override suspend fun resetDoctorAvailabilityPlan(
        clinic: Clinic,
        doctor: DoctorProfile,
        dateKeys: List<String>,
    ): Result<Int> = runCfMutation {
        val res = cf.resetDoctorAvailability(clinic.id, doctor.id, dateKeys)
        res.optInt("deletedCount", dateKeys.size)
    }

    override suspend fun saveAvailabilityPlanRange(
        clinic: Clinic,
        startDateKey: String,
        endDateKey: String,
        status: AvailabilityStatus,
        returnDateKey: String,
        note: String,
    ): Result<Int> = runCfMutation {
        val dates = QueueBusinessRules.expandDateRange(startDateKey, endDateKey)
        require(dates.isNotEmpty()) { "Choose valid start and end dates (YYYY-MM-DD, end >= start)." }
        val payload = JSONObject()
            .put("dateKeys", JSONArray(dates))
            .put("status", status.name)
            .put("returnDate", returnDateKey.trim())
            .put("note", note.trim())
        val res = cf.saveClinicAvailability(clinic.id, payload)
        res.optInt("savedCount", dates.size)
    }

    override suspend fun resetAvailabilityPlan(clinic: Clinic, dateKeys: List<String>): Result<Int> = runCfMutation {
        val res = cf.resetClinicAvailability(clinic.id, dateKeys)
        res.optInt("deletedCount", dateKeys.size)
    }

    // --- D1 / WORKER JSON -> DOMAIN MAPPERS ---

    private fun parseStringList(raw: Any?): List<String> {
        return when (raw) {
            is JSONArray -> (0 until raw.length()).mapNotNull { raw.optString(it).takeIf { s -> s.isNotBlank() } }
            is String -> runCatching {
                val arr = JSONArray(raw)
                (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { s -> s.isNotBlank() } }
            }.getOrDefault(emptyList())
            else -> emptyList()
        }
    }

    private fun parseIntList(raw: Any?, fallback: List<Int> = emptyList()): List<Int> {
        return when (raw) {
            is JSONArray -> (0 until raw.length()).mapNotNull { idx ->
                val v = raw.optInt(idx, -1)
                if (v in 0..6) v else null
            }
            is String -> runCatching {
                val arr = JSONArray(raw)
                (0 until arr.length()).mapNotNull { idx ->
                    val v = arr.optInt(idx, -1)
                    if (v in 0..6) v else null
                }
            }.getOrDefault(fallback)
            else -> fallback
        }
    }

    private fun parseTimestamp(raw: Any?): Timestamp? {
        return when (raw) {
            is Number -> {
                val ms = raw.toLong().let { if (it in 1L..9_999_999_999L) it * 1000L else it }
                if (ms > 0L) Timestamp(Date(ms)) else null
            }
            is String -> {
                val trimmed = raw.trim()
                if (trimmed.isEmpty()) return null
                trimmed.toLongOrNull()?.let { n ->
                    val ms = if (n in 1L..9_999_999_999L) n * 1000L else n
                    return Timestamp(Date(ms))
                }
                val patterns = listOf("yyyy-MM-dd'T'HH:mm:ss.SSSX", "yyyy-MM-dd'T'HH:mm:ssX", "yyyy-MM-dd HH:mm:ss")
                patterns.firstNotNullOfOrNull { p ->
                    runCatching {
                        SimpleDateFormat(p, Locale.US).apply {
                            timeZone = TimeZone.getTimeZone("UTC")
                        }.parse(trimmed)
                    }.getOrNull()
                }?.let { Timestamp(it) }
            }
            else -> null
        }
    }

    private fun mapClinic(obj: JSONObject): Clinic {
        return Clinic(
            id = obj.optString("id"),
            ownerUid = obj.optString("ownerUid", obj.optString("owner_uid")),
            staffUids = parseStringList(obj.opt("staffUids")),
            doctorUids = parseStringList(obj.opt("doctorUids")),
            receptionistUids = parseStringList(obj.opt("receptionistUids")),
            active = obj.optInt("active", if (obj.optBoolean("active", true)) 1 else 0) == 1 || obj.optBoolean("active", true),
            themeId = obj.optString("themeId", obj.optString("theme_id")).ifBlank { "teal" },
            clinicName = obj.optString("clinicName", obj.optString("clinic_name")),
            townOrCity = obj.optString("townOrCity", obj.optString("town_or_city")),
            doctorName = obj.optString("doctorName", obj.optString("doctor_name")),
            doctorSpecialization = obj.optString("doctorSpecialization", obj.optString("doctor_specialization")),
            logoImageData = obj.optString("logoImageData", obj.optString("logo_image_data")),
            address = obj.optString("address"),
            contactNumber = obj.optString("contactNumber", obj.optString("contact_number")),
            whatsappNumber = obj.optString("whatsappNumber", obj.optString("whatsapp_number")),
            email = obj.optString("email"),
            workingDays = parseIntList(
                obj.opt("workingDays") ?: obj.opt("working_days_json"),
                listOf(1, 2, 3, 4, 5, 6),
            ),
            workingHours = obj.optString("workingHours", obj.optString("working_hours")).ifBlank { "09:00 AM - 07:00 PM" },
            clinicInfo = obj.optString("clinicInfo", obj.optString("clinic_info")),
            setupCompleted = obj.optInt("setupCompleted", 1) == 1 || obj.optBoolean("setupCompleted", true),
            upiId = obj.optString("upiId", obj.optString("upi_id")),
            upiPayeeName = obj.optString("upiPayeeName", obj.optString("upi_payee_name")),
            upiQrImageData = obj.optString("upiQrImageData", obj.optString("upi_qr_image_data")),
            minAdvanceInr = obj.optLong("minAdvanceInr", obj.optLong("min_advance_inr", 100L)),
            dailyCapacity = obj.optLong("dailyCapacity", obj.optLong("daily_capacity", 40L)),
            sundayClosed = obj.optInt("sundayClosed", obj.optInt("sunday_closed", 1)) == 1 || obj.optBoolean("sundayClosed", true),
            doctorLocationStatus = obj.optString("doctorLocationStatus", obj.optString("doctor_location_status")).ifBlank { DoctorLocationStatus.IN_CLINIC.name },
            consultationStatus = obj.optString("consultationStatus", obj.optString("consultation_status")).ifBlank { ConsultationStatus.NOT_STARTED.name },
            activeOperatingDate = obj.optString("activeOperatingDate", obj.optString("active_operating_date")),
            currentQueueNumber = obj.optLong("currentQueueNumber", obj.optLong("current_queue_number", 0L)),
            currentAppointmentId = obj.optString("currentAppointmentId", obj.optString("current_appointment_id")),
            extendedHoursNote = obj.optString("extendedHoursNote", obj.optString("extended_hours_note")),
            driveConnected = obj.optInt("driveConnected", obj.optInt("drive_connected", 0)) == 1 || obj.optBoolean("driveConnected", false),
            driveAccountEmail = obj.optString("driveAccountEmail", obj.optString("drive_account_email")),
            driveFolderName = obj.optString("driveFolderName", obj.optString("drive_folder_name")),
            driveLastBackupAt = obj.optString("driveLastBackupAt", obj.optString("drive_last_backup_at")),
            autoBackupEnabled = obj.optInt("autoBackupEnabled", obj.optInt("auto_backup_enabled", 1)) == 1 || obj.optBoolean("autoBackupEnabled", true),
            whatsappEnabled = obj.optInt("whatsappEnabled", obj.optInt("whatsapp_enabled", 0)) == 1 || obj.optBoolean("whatsappEnabled", false),
            whatsappApiKey = "",
            voiceAlertsEnabled = obj.optInt("voiceAlertsEnabled", obj.optInt("voice_alerts_enabled", 1)) == 1 || obj.optBoolean("voiceAlertsEnabled", true),
        )
    }

    private fun mapDoctor(obj: JSONObject): DoctorProfile {
        val id = obj.optString("id")
        return DoctorProfile(
            id = id,
            clinicId = obj.optString("clinicId", obj.optString("clinic_id")),
            doctorId = obj.optString("doctorId", obj.optString("doctor_id")).ifBlank { id },
            uid = obj.optString("uid"),
            email = obj.optString("email"),
            name = obj.optString("name"),
            designation = obj.optString("designation"),
            specialization = obj.optString("specialization"),
            qualification = obj.optString("qualification"),
            contactNumber = obj.optString("contactNumber", obj.optString("contact_number")),
            photoImageData = obj.optString("photoImageData", obj.optString("photo_image_data")),
            description = obj.optString("description"),
            active = obj.optInt("active", if (obj.optBoolean("active", true)) 1 else 0) == 1 || obj.optBoolean("active", true),
            workingDays = parseIntList(obj.opt("workingDays") ?: obj.opt("working_days_json"), listOf(1, 2, 3, 4, 5, 6)),
            startTime = obj.optString("startTime", obj.optString("start_time")).ifBlank { "09:00" },
            endTime = obj.optString("endTime", obj.optString("end_time")).ifBlank { "17:00" },
            currentLocationStatus = obj.optString("currentLocationStatus", obj.optString("current_location_status")).ifBlank { DoctorLocationStatus.IN_CLINIC.name },
            consultationStatus = obj.optString("consultationStatus", obj.optString("consultation_status")).ifBlank { ConsultationStatus.NOT_STARTED.name },
            activeOperatingDate = obj.optString("activeOperatingDate", obj.optString("active_operating_date")),
            currentQueueNumber = obj.optLong("currentQueueNumber", obj.optLong("current_queue_number", 0L)),
            currentAppointmentId = obj.optString("currentAppointmentId", obj.optString("current_appointment_id")),
            extendedHoursNote = obj.optString("extendedHoursNote", obj.optString("extended_hours_note")),
            isRemoved = obj.optInt("isRemoved", obj.optInt("is_removed", 0)) == 1 || obj.optBoolean("isRemoved", false),
            removedAt = obj.optString("removedAt", obj.optString("removed_at")),
        )
    }

    private fun mapReceptionist(obj: JSONObject): ReceptionistProfile {
        val id = obj.optString("id")
        return ReceptionistProfile(
            id = id,
            clinicId = obj.optString("clinicId", obj.optString("clinic_id")),
            receptionistId = obj.optString("receptionistId", obj.optString("receptionist_id")).ifBlank { id },
            uid = obj.optString("uid"),
            name = obj.optString("name"),
            email = obj.optString("email"),
            contactNumber = obj.optString("contactNumber", obj.optString("contact_number")),
            active = obj.optInt("active", if (obj.optBoolean("active", true)) 1 else 0) == 1 || obj.optBoolean("active", true),
        )
    }

    private fun mapAppointment(obj: JSONObject): Appointment {
        return Appointment(
            id = obj.optString("id"),
            clinicId = obj.optString("clinicId", obj.optString("clinic_id")),
            bookedByUid = obj.optString("bookedByUid", obj.optString("booked_by_uid")),
            operatingDate = obj.optString("operatingDate", obj.optString("operating_date")),
            queueNumber = obj.optLong("queueNumber", obj.optLong("queue_number", 0L)),
            queueLabel = obj.optString("queueLabel", obj.optString("queue_label")),
            bookingRef = obj.optString("bookingRef", obj.optString("booking_ref")),
            doctorId = obj.optString("doctorId", obj.optString("doctor_id")),
            doctorUid = obj.optString("doctorUid", obj.optString("doctor_uid")),
            doctorName = obj.optString("doctorName", obj.optString("doctor_name")),
            doctorSpecialization = obj.optString("doctorSpecialization", obj.optString("doctor_specialization")),
            bookingSource = obj.optString("bookingSource", obj.optString("booking_source")).ifBlank { BookingSource.ONLINE.name },
            patientName = obj.optString("patientName", obj.optString("patient_name")),
            mobileNumber = obj.optString("mobileNumber", obj.optString("mobile_number")),
            villageOrTown = obj.optString("villageOrTown", obj.optString("village_or_town")),
            mobileOwnership = obj.optString("mobileOwnership", obj.optString("mobile_ownership")).ifBlank { MobileOwnership.PATIENT_OWN.name },
            queueStatus = obj.optString("queueStatus", obj.optString("queue_status")).ifBlank { QueueStatus.WAITING.name },
            paymentStatus = obj.optString("paymentStatus", obj.optString("payment_status")).ifBlank { PaymentStatus.PENDING.name },
            paymentMethod = obj.optString("paymentMethod", obj.optString("payment_method")).ifBlank { PaymentMethod.NONE.name },
            advanceAmountInr = obj.optLong("advanceAmountInr", obj.optLong("advance_amount_inr", 0L)),
            paidAmountInr = obj.optLong("paidAmountInr", obj.optLong("paid_amount_inr", 0L)),
            refundedAmountInr = obj.optLong("refundedAmountInr", obj.optLong("refunded_amount_inr", 0L)),
            paymentReference = obj.optString("paymentReference", obj.optString("payment_reference")),
            arrived = obj.optInt("arrived", 0) == 1 || obj.optBoolean("arrived", false),
            emergencyPriority = obj.optInt("emergencyPriority", obj.optInt("emergency_priority", 0)) == 1 || obj.optBoolean("emergencyPriority", false),
            absentReturnPriority = obj.optInt("absentReturnPriority", obj.optInt("absent_return_priority", 0)) == 1 || obj.optBoolean("absentReturnPriority", false),
            overrideUsed = obj.optInt("overrideUsed", obj.optInt("override_used", 0)) == 1 || obj.optBoolean("overrideUsed", false),
            overrideType = obj.optString("overrideType", obj.optString("override_type")).ifBlank { OverrideType.NONE.name },
            overrideReason = obj.optString("overrideReason", obj.optString("override_reason")),
            voiceAlertEventId = obj.optString("voiceAlertEventId", obj.optString("voice_alert_event_id")),
            lastVoiceAlertAt = parseTimestamp(obj.opt("lastVoiceAlertAt") ?: obj.opt("last_voice_alert_at")),
            createdAt = parseTimestamp(obj.opt("createdAt") ?: obj.opt("created_at")),
            updatedAt = parseTimestamp(obj.opt("updatedAt") ?: obj.opt("updated_at")),
        )
    }

    private fun mapClinicAvailability(obj: JSONObject): AvailabilityPlan {
        return AvailabilityPlan(
            id = obj.optString("id"),
            clinicId = obj.optString("clinicId", obj.optString("clinic_id")),
            dateKey = obj.optString("dateKey", obj.optString("date_key")),
            status = obj.optString("status", AvailabilityStatus.IN_TOWN.name),
            returnDate = obj.optString("returnDate", obj.optString("return_date")),
            planGroupId = obj.optString("planGroupId", obj.optString("plan_group_id")),
            note = obj.optString("note"),
        )
    }

    private fun mapDoctorAvailability(obj: JSONObject): DoctorAvailabilityPlan {
        return DoctorAvailabilityPlan(
            id = obj.optString("id"),
            clinicId = obj.optString("clinicId", obj.optString("clinic_id")),
            doctorId = obj.optString("doctorId", obj.optString("doctor_id")),
            dateKey = obj.optString("dateKey", obj.optString("date_key")),
            status = obj.optString("status", AvailabilityStatus.IN_CLINIC.name),
            returnDate = obj.optString("returnDate", obj.optString("return_date")),
            planGroupId = obj.optString("planGroupId", obj.optString("plan_group_id")),
            note = obj.optString("note"),
        )
    }

    private fun mapAuditLog(obj: JSONObject): AuditLog {
        return AuditLog(
            id = obj.optString("id"),
            clinicId = obj.optString("clinicId", obj.optString("clinic_id")),
            actorUid = obj.optString("actorUid", obj.optString("actor_uid")),
            actorRole = obj.optString("actorRole", obj.optString("actor_role")).ifBlank { "ADMIN" },
            action = obj.optString("action"),
            targetId = obj.optString("targetId", obj.optString("target_id")),
            details = obj.optString("details"),
            createdAt = parseTimestamp(obj.opt("createdAt") ?: obj.opt("created_at")),
        )
    }

    private fun mapPatientProfile(obj: JSONObject): PatientProfileRecord {
        return PatientProfileRecord(
            id = obj.optString("id"),
            clinicId = obj.optString("clinicId", obj.optString("clinic_id")),
            patientId = obj.optString("patientId", obj.optString("patient_id")),
            name = obj.optString("name"),
            mobileNumber = obj.optString("mobileNumber", obj.optString("mobile_number")),
            village = obj.optString("village"),
            registrationDate = obj.optString("registrationDate", obj.optString("registration_date")),
            lastVisitDate = obj.optString("lastVisitDate", obj.optString("last_visit_date")),
            whatsappConsent = obj.optInt("whatsappConsent", obj.optInt("whatsapp_consent", 0)) == 1 || obj.optBoolean("whatsappConsent", false),
            whatsappConsentDate = obj.optString("whatsappConsentDate", obj.optString("whatsapp_consent_date")),
            recordStatus = obj.optString("recordStatus", obj.optString("record_status")).ifBlank { "ACTIVE" },
        )
    }

    private fun mapVoiceAlert(obj: JSONObject): VoiceAlertLogRecord {
        return VoiceAlertLogRecord(
            id = obj.optString("id", obj.optString("logId")),
            clinicId = obj.optString("clinicId", obj.optString("clinic_id")),
            appointmentId = obj.optString("appointmentId", obj.optString("appointment_id")),
            doctorId = obj.optString("doctorId", obj.optString("doctor_id")),
            patientName = obj.optString("patientName", obj.optString("patient_name")),
            mobileNumber = obj.optString("mobileNumber", obj.optString("mobile_number")),
            queueNumber = obj.optLong("queueNumber", obj.optLong("queue_number", 0L)),
            queueLabel = obj.optString("queueLabel", obj.optString("queue_label")),
            queuePosition = obj.optInt("queuePosition", obj.optInt("queue_position", 1)),
            announcementText = obj.optString("announcementText", obj.optString("announcement_text"))
                .ifBlank { "ನಿಮ್ಮ ಸರದಿ ಬಂದಿದೆ, ದಯವಿಟ್ಟು ಸಿದ್ಧರಾಗಿ." },
            deliveryStatus = obj.optString("deliveryStatus", obj.optString("delivery_status")).ifBlank { "SENT" },
            audioPlayedLocally = false,
            fcmDispatched = obj.optInt("fcmDispatched", if (obj.optBoolean("fcmDispatched", false)) 1 else 0) == 1 || obj.optBoolean("fcmDispatched", false),
            timestamp = obj.optString("timestamp"),
        )
    }

    companion object {
        private fun defaultOkHttpClient(): OkHttpClient =
            OkHttpClient.Builder()
                .connectTimeout(10, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.MILLISECONDS)
                .build()
    }
}
