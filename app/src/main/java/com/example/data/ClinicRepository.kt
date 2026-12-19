package com.example.data

import android.content.Context
import com.example.R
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
import com.google.firebase.Firebase
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.auth
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreException
import com.google.firebase.firestore.SetOptions
import com.google.firebase.firestore.snapshots
import com.google.firebase.functions.functions
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

private const val LICENSED_CLINIC_API_BASE_URL = "https://clinicqueue-licensed-clinic-api.ezygames1234.workers.dev"
private const val FUNCTIONS_REGION = "asia-south1"

class ClinicRepository(
    private val db: FirebaseFirestore,
    private val auth: FirebaseAuth = Firebase.auth,
) : ClinicDataSource {
    constructor(context: Context) : this(
        FirebaseFirestore.getInstance(
            context.applicationContext.getString(R.string.firestore_database_id)
        )
    )

    private fun requireUserId(): String =
        auth.currentUser?.uid
            ?: throw IllegalStateException("User must be signed in with Google before accessing Firestore.")

    override suspend fun isPlatformAdmin(uid: String, email: String): Boolean {
        if (email.trim().equals("ezygames1234@gmail.com", ignoreCase = true)) return true
        return runCatching {
            db.collection("admins").document(uid).get().await().exists()
        }.getOrDefault(false)
    }

    // --- REALTIME OBSERVATION STREAMS ---

    override fun observeActiveClinicsWithMetadata(): Flow<SnapshotData<List<Clinic>>> = flow {
        val uid = requireUserId()
        val path = "clinics"
        emitAll(
            db.collection("clinics")
                .whereEqualTo("active", true)
                .snapshots()
                .map { snap ->
                    SnapshotData(
                        items = snap.toObjects(Clinic::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
                            .sortedBy { it.clinicName.lowercase() },
                        isFromCache = snap.metadata.isFromCache,
                        hasPendingWrites = snap.metadata.hasPendingWrites(),
                    )
                }
                .catch { error ->
                    logStreamErrorIfSignedIn(error, uid, OperationType.LIST, path)
                    throw error
                }
        )
    }

    override fun observeVoiceAlertLogs(clinicId: String): Flow<List<VoiceAlertLogRecord>> = flow {
        val uid = requireUserId()
        require(clinicId.isNotBlank()) { "Clinic ID must not be blank" }
        val path = "clinics/$clinicId/voiceAlertLogs"
        emitAll(
            db.collection("clinics").document(clinicId).collection("voiceAlertLogs")
                .snapshots()
                .map { snap ->
                    snap.toObjects(VoiceAlertLogRecord::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
                        .sortedByDescending { it.createdAt?.toDate()?.time ?: 0L }
                }
                .catch { error ->
                    logStreamErrorIfSignedIn(error, uid, OperationType.LIST, path)
                    throw error
                }
        )
    }

    override fun observePatientDirectory(clinicId: String): Flow<List<PatientProfileRecord>> = flow {
        val uid = requireUserId()
        require(clinicId.isNotBlank()) { "Clinic ID must not be blank" }
        val path = "clinics/$clinicId/patientDirectory"
        emitAll(
            db.collection("clinics").document(clinicId).collection("patientDirectory")
                .snapshots()
                .map { snap ->
                    snap.toObjects(PatientProfileRecord::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
                        .sortedBy { it.name.lowercase() }
                }
                .catch { error ->
                    logStreamErrorIfSignedIn(error, uid, OperationType.LIST, path)
                    throw error
                }
        )
    }

    override fun observeActiveClinics(): Flow<List<Clinic>> =
        observeActiveClinicsWithMetadata().map { it.items }

    override fun observeAvailability(clinicId: String): Flow<List<AvailabilityPlan>> = flow {
        val uid = requireUserId()
        require(clinicId.isNotBlank()) { "Clinic ID must not be blank" }
        val path = "clinics/$clinicId/availability"
        emitAll(
            db.collection("clinics").document(clinicId).collection("availability")
                .whereEqualTo("clinicId", clinicId)
                .snapshots()
                .map { snap ->
                    snap.toObjects(AvailabilityPlan::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
                        .sortedBy { it.dateKey }
                }
                .catch { error ->
                    logStreamErrorIfSignedIn(error, uid, OperationType.LIST, path)
                    throw error
                }
        )
    }

    override fun observeDoctorAvailability(clinicId: String): Flow<List<DoctorAvailabilityPlan>> = flow {
        val uid = requireUserId()
        require(clinicId.isNotBlank()) { "Clinic ID must not be blank" }
        val path = "clinics/$clinicId/doctorAvailability"
        emitAll(
            db.collection("clinics").document(clinicId).collection("doctorAvailability")
                .whereEqualTo("clinicId", clinicId)
                .snapshots()
                .map { snap ->
                    snap.toObjects(DoctorAvailabilityPlan::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
                        .sortedWith(compareBy<DoctorAvailabilityPlan> { it.dateKey }.thenBy { it.doctorId })
                }
                .catch { error ->
                    logStreamErrorIfSignedIn(error, uid, OperationType.LIST, path)
                    throw error
                }
        )
    }

    override fun observeMyAppointments(clinicId: String, userId: String): Flow<List<Appointment>> = flow {
        val uid = requireUserId()
        check(uid == userId) { "Signed-in user mismatch" }
        require(clinicId.isNotBlank()) { "Clinic ID must not be blank" }
        val path = "clinics/$clinicId/appointments"
        emitAll(
            db.collection("clinics").document(clinicId).collection("appointments")
                .whereEqualTo("bookedByUid", userId)
                .snapshots()
                .map { snap ->
                    snap.toObjects(Appointment::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
                        .sortedWith(compareByDescending<Appointment> { it.operatingDate }.thenBy { it.queueNumber })
                }
                .catch { error ->
                    logStreamErrorIfSignedIn(error, uid, OperationType.LIST, path)
                    throw error
                }
        )
    }

    /**
     * Full clinic appointment stream for Clinic Owner, Receptionists, and Platform Admin.
     * Queries by clinicId so newly added receptionists can still see historical clinic records.
     */
    override fun observeClinicAppointmentsForStaff(clinicId: String, staffUid: String): Flow<List<Appointment>> = flow {
        val uid = requireUserId()
        check(uid == staffUid) { "Signed-in staff mismatch" }
        require(clinicId.isNotBlank()) { "Clinic ID must not be blank" }
        val path = "clinics/$clinicId/appointments"
        emitAll(
            db.collection("clinics").document(clinicId).collection("appointments")
                .whereEqualTo("clinicId", clinicId)
                .snapshots()
                .map { snap ->
                    snap.toObjects(Appointment::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
                        .sortedWith(compareBy<Appointment> { it.operatingDate }.thenBy { it.queueNumber })
                }
                .catch { error ->
                    logStreamErrorIfSignedIn(error, uid, OperationType.LIST, path)
                    throw error
                }
        )
    }

    /**
     * Isolated appointment stream for a non-owner Doctor.
     * Enforces `.whereEqualTo("doctorUid", doctorUid)` so Doctor A never sees Doctor B's patients
     * and matches Firestore list security rules.
     */
    override fun observeClinicAppointmentsForDoctor(clinicId: String, doctorUid: String): Flow<List<Appointment>> = flow {
        val uid = requireUserId()
        check(uid == doctorUid) { "Signed-in doctor mismatch" }
        require(clinicId.isNotBlank()) { "Clinic ID must not be blank" }
        val path = "clinics/$clinicId/appointments"
        emitAll(
            db.collection("clinics").document(clinicId).collection("appointments")
                .whereEqualTo("doctorUid", doctorUid)
                .snapshots()
                .map { snap ->
                    snap.toObjects(Appointment::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
                        .sortedWith(compareBy<Appointment> { it.operatingDate }.thenBy { it.queueNumber })
                }
                .catch { error ->
                    logStreamErrorIfSignedIn(error, uid, OperationType.LIST, path)
                    throw error
                }
        )
    }

    // Patient doctor discovery uses the existing authenticated/licensed API.
    // Staff retain the full Firestore directory (including inactive profiles) for administration.
    override fun observeDoctors(clinicId: String, staffAccess: Boolean): Flow<List<DoctorProfile>> = flow {
        val uid = requireUserId()
        require(clinicId.isNotBlank()) { "Clinic ID must not be blank" }
        if (staffAccess) {
            val path = "clinics/$clinicId/doctors"
            emitAll(
                db.collection("clinics").document(clinicId).collection("doctors")
                    .snapshots()
                    .map { snap ->
                        val list = snap.toObjects(DoctorProfile::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
                        QueueBusinessRules.sortDoctorsWithDoctor1First(list)
                    }
                    .catch { error ->
                        logStreamErrorIfSignedIn(error, uid, OperationType.LIST, path)
                        throw error
                    }
            )
        } else {
            while (true) {
                emit(fetchClinicDoctors(clinicId))
                delay(120_000L)
            }
        }
    }

    override fun observeReceptionists(clinicId: String): Flow<List<ReceptionistProfile>> = flow {
        val uid = requireUserId()
        require(clinicId.isNotBlank()) { "Clinic ID must not be blank" }
        val path = "clinics/$clinicId/receptionists"
        emitAll(
            db.collection("clinics").document(clinicId).collection("receptionists")
                .snapshots()
                .map { snap ->
                    snap.toObjects(ReceptionistProfile::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
                        .sortedBy { it.name.lowercase() }
                }
                .catch { error ->
                    logStreamErrorIfSignedIn(error, uid, OperationType.LIST, path)
                    throw error
                }
        )
    }

    private suspend fun fetchClinicDoctors(clinicId: String): List<DoctorProfile> = withContext(Dispatchers.IO) {
        val user = auth.currentUser ?: throw IllegalStateException("Sign in before loading doctors.")
        val token = user.getIdToken(false).await().token
            ?: throw IllegalStateException("Could not obtain Firebase sign-in token.")
        val connection = (URL("$LICENSED_CLINIC_API_BASE_URL/v1/clinics/$clinicId/doctors").openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 10_000
            readTimeout = 15_000
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Accept", "application/json")
        }
        try {
            val status = connection.responseCode
            val body = (if (status in 200..299) connection.inputStream else connection.errorStream)
                ?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (status !in 200..299) {
                val code = runCatching { JSONObject(body).optString("error") }.getOrNull().orEmpty()
                throw IllegalStateException(
                    when (code) {
                        "UNAUTHENTICATED", "TOKEN_EXPIRED" -> "Your sign-in has expired. Sign in again."
                        "LICENSE_NOT_ACTIVE" -> "The ClinicQueue licence is not active."
                        "CLINIC_NOT_FOUND" -> "This clinic is not currently available for booking."
                        else -> code.ifBlank { "Unable to load doctors (HTTP $status)." }
                    }
                )
            }
            val doctors = JSONObject(body).optJSONArray("doctors") ?: org.json.JSONArray()
            (0 until doctors.length()).mapNotNull { index ->
                val item = doctors.optJSONObject(index) ?: return@mapNotNull null
                val id = item.optString("id")
                if (id.isBlank()) return@mapNotNull null
                val days = item.optJSONArray("workingDays")?.let { values ->
                    (0 until values.length()).mapNotNull { values.optInt(it, -1).takeIf { day -> day in 0..6 } }
                }.orEmpty()
                DoctorProfile(
                    id = id,
                    clinicId = clinicId,
                    doctorId = item.optString("doctorId", id),
                    name = item.optString("name"),
                    designation = item.optString("designation"),
                    specialization = item.optString("specialization"),
                    qualification = item.optString("qualification"),
                    photoImageData = item.optString("photoImageData"),
                    description = item.optString("description"),
                    active = item.optBoolean("active", false),
                    workingDays = if (item.has("workingDays")) days else (0..6).toList(),
                    startTime = item.optString("startTime", "09:00"),
                    endTime = item.optString("endTime", "17:00"),
                    currentLocationStatus = item.optString("currentLocationStatus", DoctorLocationStatus.IN_CLINIC.name),
                    consultationStatus = item.optString("consultationStatus", ConsultationStatus.NOT_STARTED.name),
                    activeOperatingDate = item.optString("activeOperatingDate"),
                    currentQueueNumber = item.optLong("currentQueueNumber", 0L),
                    currentAppointmentId = item.optString("currentAppointmentId"),
                    extendedHoursNote = item.optString("extendedHoursNote"),
                    isRemoved = item.optBoolean("isRemoved", false),
                )
            }.filter { it.active && !it.isRemoved }.let { QueueBusinessRules.sortDoctorsWithDoctor1First(it) }
        } finally {
            connection.disconnect()
        }
    }

    override suspend fun saveDoctor(clinicId: String, doctor: DoctorProfile): Result<String> {
        val path = "clinics/$clinicId/doctors/${doctor.id.ifBlank { "new" }}"
        return try {
            val uid = requireUserId()
            require(clinicId.isNotBlank())
            require(doctor.name.trim().length in 2..80) { "Doctor name must be 2-80 characters" }
            require(doctor.specialization.trim().length in 2..80) { "Specialisation must be 2-80 characters" }
            require(doctor.workingDays.all { it in 0..6 } && doctor.workingDays.distinct().size == doctor.workingDays.size) { "Select valid working days" }
            val timeRegex = Regex("^(?:[01]\\d|2[0-3]):[0-5]\\d$")
            require(doctor.startTime.matches(timeRegex) && doctor.endTime.matches(timeRegex) && doctor.startTime < doctor.endTime) {
                "Enter valid working hours (start time before end time)"
            }
            validateOptionalImage(doctor.photoImageData, 450_000, "Doctor photo")

            val clinicRef = db.collection("clinics").document(clinicId)
            val clinicSnap = clinicRef.get().await()
            val clinicStaffUids = (clinicSnap.get("staffUids") as? List<*>)
                ?.mapNotNull { it?.toString()?.takeIf { s -> s.isNotBlank() } }
                ?.takeIf { it.isNotEmpty() } ?: listOf(uid)

            val doctorsCol = clinicRef.collection("doctors")
            val existingDoctorsSnap = doctorsCol.get().await()
            val existingDoctors = existingDoctorsSnap.toObjects(DoctorProfile::class.java)

            val docRef = if (doctor.id.isNotBlank()) {
                doctorsCol.document(doctor.id)
            } else {
                val nextDocCode = QueueBusinessRules.generateNextDoctorId(existingDoctors)
                val internalId = if (nextDocCode == "DR001") "DR001" else "doc_" + java.util.UUID.randomUUID().toString().take(12)
                doctorsCol.document(internalId)
            }

            val existingSnap = docRef.get().await()
            val existingDoctorId = existingSnap.getString("doctorId").orEmpty()
            val permanentDoctorId = when {
                existingDoctorId.isNotBlank() -> existingDoctorId
                doctor.doctorId.isNotBlank() -> doctor.doctorId.trim()
                docRef.id == "DR001" -> "DR001"
                else -> QueueBusinessRules.generateNextDoctorId(existingDoctors)
            }

            val payload = mutableMapOf<String, Any>(
                "clinicId" to clinicId,
                "doctorId" to permanentDoctorId,
                "uid" to doctor.uid.trim(),
                "email" to doctor.email.trim().lowercase(),
                "name" to doctor.name.trim(),
                "designation" to doctor.designation.trim().take(80),
                "specialization" to doctor.specialization.trim(),
                "qualification" to doctor.qualification.trim().take(120),
                "contactNumber" to doctor.contactNumber.trim().take(24),
                "photoImageData" to doctor.photoImageData,
                "description" to doctor.description.trim().take(400),
                "active" to doctor.active,
                "isRemoved" to false,
                "removedAt" to "",
                "workingDays" to doctor.workingDays,
                "startTime" to doctor.startTime,
                "endTime" to doctor.endTime,
                "currentLocationStatus" to doctor.locationEnum().name,
                "consultationStatus" to doctor.consultationEnum().name,
                "activeOperatingDate" to doctor.activeOperatingDate,
                "currentQueueNumber" to doctor.currentQueueNumber,
                "currentAppointmentId" to doctor.currentAppointmentId,
                "extendedHoursNote" to doctor.extendedHoursNote.trim().take(120),
                "updatedAt" to FieldValue.serverTimestamp(),
            )
            if (!existingSnap.exists()) {
                payload["createdAt"] = FieldValue.serverTimestamp()
            }

            docRef.set(payload, SetOptions.merge()).await()

            // Audit log for doctor creation
            if (!existingSnap.exists()) {
                val auditRef = clinicRef.collection("auditLogs").document()
                auditRef.set(
                    mapOf(
                        "clinicId" to clinicId,
                        "staffUids" to clinicStaffUids,
                        "actorUid" to uid,
                        "actorRole" to "ADMIN",
                        "action" to "DOCTOR_ADDED",
                        "targetId" to docRef.id,
                        "details" to "Doctor $permanentDoctorId (${doctor.name}) added with internal ID ${docRef.id}".take(300),
                        "createdAt" to FieldValue.serverTimestamp(),
                    )
                ).await()
            }

            syncClinicStaffRoster(clinicId)
            Result.success(docRef.id)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    override suspend fun setDoctorActive(clinicId: String, doctorId: String, active: Boolean): Result<Unit> {
        val path = "clinics/$clinicId/doctors/$doctorId"
        return try {
            requireUserId()
            require(clinicId.isNotBlank() && doctorId.isNotBlank())
            val doctorRef = db.collection("clinics").document(clinicId).collection("doctors").document(doctorId)
            val doctorSnapshot = doctorRef.get().await()
            if (!doctorSnapshot.exists() && doctorId == "legacy-primary") {
                throw IllegalStateException("Save the primary doctor's profile first before changing active status.")
            }
            doctorRef.update(mapOf("active" to active, "updatedAt" to FieldValue.serverTimestamp())).await()
            syncClinicStaffRoster(clinicId)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    override suspend fun removeDoctor(clinicId: String, doctorId: String): Result<Unit> {
        val path = "clinics/$clinicId/doctors/$doctorId"
        return try {
            val uid = requireUserId()
            require(clinicId.isNotBlank() && doctorId.isNotBlank())
            require(doctorId != "DR001" && doctorId != "legacy-primary") {
                "Doctor No. 1 represents the clinic owner and primary doctor and cannot be removed."
            }

            val docRef = db.collection("clinics").document(clinicId)
                .collection("doctors").document(doctorId)
            val doctorSnap = docRef.get().await()
            if (!doctorSnap.exists()) {
                throw IllegalStateException("Doctor profile not found.")
            }
            val docName = doctorSnap.getString("name").orEmpty()
            val docCode = doctorSnap.getString("doctorId").orEmpty().ifBlank { doctorId }
            require(docCode != "DR001") {
                "Doctor No. 1 represents the clinic owner and primary doctor and cannot be removed."
            }

            // Check if this doctor has any upcoming active appointments in queue using single-field query
            val clinicRef = db.collection("clinics").document(clinicId)
            val clinicSnap = clinicRef.get().await()
            val clinicStaffUids = (clinicSnap.get("staffUids") as? List<*>)
                ?.mapNotNull { it?.toString()?.takeIf { s -> s.isNotBlank() } }
                ?.takeIf { it.isNotEmpty() } ?: listOf(uid)

            val allClinicAppts = clinicRef.collection("appointments")
                .whereEqualTo("clinicId", clinicId)
                .get()
                .await()
                .toObjects(Appointment::class.java)

            val totalActive = allClinicAppts.count { appt ->
                (appt.doctorId == doctorId || appt.doctorId == docCode) &&
                    appt.queueStatusEnum() in setOf(QueueStatus.WAITING, QueueStatus.IN_CONSULTATION)
            }
            if (totalActive > 0) {
                throw IllegalStateException(
                    "Dr. $docName ($docCode) has $totalActive active patient appointment(s) in queue (Waiting / In Consultation). Please reassign or conclude their appointments before removing this doctor."
                )
            }

            // Soft-remove doctor so freed doctor number recycles while preserving historical appointments/billing
            docRef.update(
                mapOf(
                    "active" to false,
                    "isRemoved" to true,
                    "removedAt" to QueueBusinessRules.todayIstDateKey(),
                    "updatedAt" to FieldValue.serverTimestamp()
                )
            ).await()

            // Record audit log
            val auditRef = clinicRef.collection("auditLogs").document()
            auditRef.set(
                mapOf(
                    "clinicId" to clinicId,
                    "staffUids" to clinicStaffUids,
                    "actorUid" to uid,
                    "actorRole" to "ADMIN",
                    "action" to "DOCTOR_REMOVED",
                    "targetId" to doctorId,
                    "details" to "Dr. $docName ($docCode) removed. Doctor number $docCode released for recycling.".take(300),
                    "createdAt" to FieldValue.serverTimestamp(),
                )
            ).await()

            syncClinicStaffRoster(clinicId)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    override suspend fun saveReceptionist(clinicId: String, receptionist: ReceptionistProfile): Result<String> {
        val path = "clinics/$clinicId/receptionists/${receptionist.id.ifBlank { "new" }}"
        return try {
            requireUserId()
            require(clinicId.isNotBlank())
            require(receptionist.name.trim().length in 2..80) { "Receptionist name must be 2-80 characters" }

            val clinicRef = db.collection("clinics").document(clinicId)
            val col = clinicRef.collection("receptionists")
            val existingList = col.get().await().toObjects(ReceptionistProfile::class.java)

            val docRef = if (receptionist.id.isNotBlank()) {
                col.document(receptionist.id)
            } else {
                val nextId = QueueBusinessRules.generateNextReceptionistId(existingList)
                col.document(nextId)
            }
            val existingSnap = docRef.get().await()
            val permanentRecId = existingSnap.getString("receptionistId").orEmpty().ifBlank {
                receptionist.receptionistId.ifBlank { docRef.id }
            }

            val payload = mutableMapOf<String, Any>(
                "clinicId" to clinicId,
                "receptionistId" to permanentRecId,
                "uid" to receptionist.uid.trim(),
                "name" to receptionist.name.trim(),
                "email" to receptionist.email.trim().lowercase(),
                "contactNumber" to receptionist.contactNumber.trim().take(24),
                "active" to receptionist.active,
                "updatedAt" to FieldValue.serverTimestamp(),
            )
            if (!existingSnap.exists()) {
                payload["createdAt"] = FieldValue.serverTimestamp()
            }

            docRef.set(payload, SetOptions.merge()).await()
            syncClinicStaffRoster(clinicId)
            Result.success(docRef.id)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    override suspend fun setReceptionistActive(clinicId: String, receptionistId: String, active: Boolean): Result<Unit> {
        val path = "clinics/$clinicId/receptionists/$receptionistId"
        return try {
            requireUserId()
            require(clinicId.isNotBlank() && receptionistId.isNotBlank())
            db.collection("clinics").document(clinicId)
                .collection("receptionists").document(receptionistId)
                .update(mapOf("active" to active, "updatedAt" to FieldValue.serverTimestamp()))
                .await()
            syncClinicStaffRoster(clinicId)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    /**
     * Recomputes `doctorUids`, `receptionistUids`, and `staffUids` on the Clinic document from
     * active doctors & receptionists while preserving ownerUid and any manually granted UIDs.
     */
    private suspend fun syncClinicStaffRoster(
        clinicId: String,
        extraStaffUids: List<String>? = null,
        extraDoctorUids: List<String>? = null,
        extraReceptionistUids: List<String>? = null,
    ) {
        val clinicRef = db.collection("clinics").document(clinicId)
        val clinicSnap = clinicRef.get().await()
        if (!clinicSnap.exists()) return
        val clinic = clinicSnap.toObject(Clinic::class.java) ?: return
        val ownerUid = clinic.ownerUid

        val doctors = clinicRef.collection("doctors").get().await().toObjects(DoctorProfile::class.java)
        val receptionists = clinicRef.collection("receptionists").get().await().toObjects(ReceptionistProfile::class.java)

        val activeDoctorUids = doctors.filter { it.active && it.uid.isNotBlank() }.map { it.uid }
        val activeRecUids = receptionists.filter { it.active && it.uid.isNotBlank() }.map { it.uid }

        val inactiveDoctorUids = doctors.filter { !it.active && it.uid.isNotBlank() }.map { it.uid }.toSet()
        val inactiveRecUids = receptionists.filter { !it.active && it.uid.isNotBlank() }.map { it.uid }.toSet()

        val baseDocUids = extraDoctorUids ?: clinic.doctorUids.filter { it !in inactiveDoctorUids }
        val baseRecUids = extraReceptionistUids ?: clinic.receptionistUids.filter { it !in inactiveRecUids }
        val baseStaffUids = extraStaffUids ?: clinic.staffUids.filter {
            it == ownerUid || it in activeDoctorUids || it in activeRecUids || (it !in inactiveDoctorUids && it !in inactiveRecUids)
        }

        val mergedDoctors = (listOf(ownerUid) + baseDocUids + activeDoctorUids).filter { it.isNotBlank() }.distinct().take(25)
        val mergedReception = (listOf(ownerUid) + baseRecUids + activeRecUids).filter { it.isNotBlank() }.distinct().take(25)
        val mergedStaff = (listOf(ownerUid) + baseStaffUids + mergedDoctors + mergedReception).filter { it.isNotBlank() }.distinct().take(50)

        clinicRef.update(
            mapOf(
                "doctorUids" to mergedDoctors,
                "receptionistUids" to mergedReception,
                "staffUids" to mergedStaff,
                "updatedAt" to FieldValue.serverTimestamp(),
            )
        ).await()
    }

    override fun observeAuditLogs(clinicId: String, staffUid: String): Flow<List<AuditLog>> = flow {
        val uid = requireUserId()
        check(uid == staffUid) { "Signed-in staff mismatch" }
        require(clinicId.isNotBlank()) { "Clinic ID must not be blank" }
        val path = "clinics/$clinicId/auditLogs"
        emitAll(
            db.collection("clinics").document(clinicId).collection("auditLogs")
                .whereEqualTo("clinicId", clinicId)
                .snapshots()
                .map { snap ->
                    snap.toObjects(AuditLog::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
                        .sortedByDescending { it.createdAt?.seconds ?: 0L }
                }
                .catch { error ->
                    logStreamErrorIfSignedIn(error, uid, OperationType.LIST, path)
                    throw error
                }
        )
    }

    // --- CLINIC REGISTRATION & ADMIN CONFIGURATION ---

    override suspend fun createClinic(
        clinicName: String,
        townOrCity: String,
        doctorName: String,
        doctorSpecialization: String,
        upiId: String,
        upiPayeeName: String,
        upiQrImageData: String = "",
        logoImageData: String = "",
        address: String = "",
        contactNumber: String = "",
        whatsappNumber: String = "",
        email: String = "",
        workingDays: List<Int> = listOf(1, 2, 3, 4, 5, 6),
        workingHours: String = "09:00 AM - 07:00 PM",
        clinicInfo: String = "",
        minAdvanceInr: Long,
        dailyCapacity: Long,
        sundayClosed: Boolean,
        doctorDesignation: String = "Consultant",
        doctorQualification: String = "",
        linkOwnerAsDoctor: Boolean = true,
    ): Result<String> {
        var path = "clinics"
        return try {
            val uid = requireUserId()
            require(clinicName.trim().length in 2..100) { "Clinic name must be 2-100 characters" }
            require(townOrCity.trim().length in 2..80) { "Town/city must be 2-80 characters" }
            require(doctorName.trim().length in 2..80) { "Doctor name must be 2-80 characters" }
            require(doctorSpecialization.trim().length in 2..80) { "Specialization must be 2-80 characters" }
            require(upiId.trim().length in 3..100) { "UPI ID must be 3-100 characters" }
            validateOptionalImage(upiQrImageData, 650_000, "UPI QR image")
            validateOptionalImage(logoImageData, 450_000, "Clinic logo")
            require(minAdvanceInr in 0L..50000L) { "Minimum advance must be 0-50000 INR" }
            require(dailyCapacity in 1L..500L) { "Daily capacity must be 1-500" }

            val docRef = db.collection("clinics").document()
            path = docRef.path
            val today = QueueBusinessRules.todayIstDateKey()
            val cleanWorkingDays = workingDays.filter { it in 0..6 }.distinct().ifEmpty { listOf(1, 2, 3, 4, 5, 6) }
            val payload = mapOf(
                "ownerUid" to uid,
                "staffUids" to listOf(uid),
                "doctorUids" to listOf(uid),
                "receptionistUids" to listOf(uid),
                "active" to true,
                "themeId" to "teal",
                "clinicName" to clinicName.trim(),
                "townOrCity" to townOrCity.trim(),
                "doctorName" to doctorName.trim(),
                "doctorSpecialization" to doctorSpecialization.trim(),
                "logoImageData" to logoImageData,
                "address" to address.trim().take(240),
                "contactNumber" to contactNumber.trim().take(24),
                "whatsappNumber" to whatsappNumber.trim().take(24),
                "email" to email.trim().take(120),
                "workingDays" to cleanWorkingDays,
                "workingHours" to workingHours.trim().take(100),
                "clinicInfo" to clinicInfo.trim().take(600),
                "setupCompleted" to true,
                "upiId" to upiId.trim(),
                "upiPayeeName" to upiPayeeName.trim().ifBlank { clinicName.trim() },
                "upiQrImageData" to upiQrImageData,
                "minAdvanceInr" to minAdvanceInr,
                "dailyCapacity" to dailyCapacity,
                "sundayClosed" to sundayClosed,
                "doctorLocationStatus" to DoctorLocationStatus.IN_CLINIC.name,
                "consultationStatus" to ConsultationStatus.NOT_STARTED.name,
                "activeOperatingDate" to today,
                "currentQueueNumber" to 0L,
                "currentAppointmentId" to "",
                "extendedHoursNote" to "",
                "createdAt" to FieldValue.serverTimestamp(),
                "updatedAt" to FieldValue.serverTimestamp(),
            )
            docRef.set(payload).await()

            // Create the initial numbered doctor profile DR001 inside the new clinic.
            val userEmail = auth.currentUser?.email.orEmpty().trim().lowercase()
            val doctorPayload = mapOf(
                "clinicId" to docRef.id,
                "doctorId" to "DR001",
                "uid" to if (linkOwnerAsDoctor) uid else "",
                "email" to if (linkOwnerAsDoctor) userEmail else "",
                "name" to doctorName.trim(),
                "designation" to doctorDesignation.trim().take(80),
                "specialization" to doctorSpecialization.trim(),
                "qualification" to doctorQualification.trim().take(120),
                "contactNumber" to contactNumber.trim().take(24),
                "photoImageData" to "",
                "description" to "",
                "active" to true,
                "workingDays" to cleanWorkingDays,
                "startTime" to "09:00",
                "endTime" to "17:00",
                "currentLocationStatus" to DoctorLocationStatus.IN_CLINIC.name,
                "consultationStatus" to ConsultationStatus.NOT_STARTED.name,
                "activeOperatingDate" to today,
                "currentQueueNumber" to 0L,
                "currentAppointmentId" to "",
                "extendedHoursNote" to "",
                "createdAt" to FieldValue.serverTimestamp(),
                "updatedAt" to FieldValue.serverTimestamp(),
            )
            docRef.collection("doctors").document("DR001").set(doctorPayload).await()

            Result.success(docRef.id)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.CREATE, path)
            Result.failure(e)
        }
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
        logoImageData: String = "",
        address: String = "",
        contactNumber: String = "",
        whatsappNumber: String = "",
        email: String = "",
        workingDays: List<Int> = listOf(1, 2, 3, 4, 5, 6),
        workingHours: String = "09:00 AM - 07:00 PM",
        clinicInfo: String = "",
        minAdvanceInr: Long,
        dailyCapacity: Long,
        sundayClosed: Boolean,
        extraStaffUids: List<String>,
        extraDoctorUids: List<String>,
        extraReceptionistUids: List<String>,
        ownerUid: String,
    ): Result<Unit> {
        val path = "clinics/$clinicId"
        return try {
            requireUserId()
            require(clinicId.isNotBlank())
            require(clinicName.trim().length in 2..100) { "Clinic name must be 2-100 characters" }
            require(townOrCity.trim().length in 2..80) { "Town/city must be 2-80 characters" }
            require(doctorName.trim().length in 2..80) { "Doctor name must be 2-80 characters" }
            require(doctorSpecialization.trim().length in 2..80) { "Specialization must be 2-80 characters" }
            require(upiId.trim().length in 3..100) { "UPI ID must be 3-100 characters" }
            validateOptionalImage(upiQrImageData, 650_000, "UPI QR image")
            validateOptionalImage(logoImageData, 450_000, "Clinic logo")
            require(minAdvanceInr in 0L..50000L) { "Minimum advance must be 0-50000 INR" }
            require(dailyCapacity in 1L..500L) { "Daily capacity must be 1-500" }

            val cleanWorkingDays = workingDays.filter { it in 0..6 }.distinct()
            val mergedDoctors = (listOf(ownerUid) + extraDoctorUids).filter { it.isNotBlank() }.distinct().take(25)
            val mergedReception = (listOf(ownerUid) + extraReceptionistUids).filter { it.isNotBlank() }.distinct().take(25)
            val mergedStaff = (listOf(ownerUid) + extraStaffUids + mergedDoctors + mergedReception)
                .filter { it.isNotBlank() }.distinct().take(50)

            db.collection("clinics").document(clinicId).update(
                mapOf(
                    "clinicName" to clinicName.trim(),
                    "townOrCity" to townOrCity.trim(),
                    "doctorName" to doctorName.trim(),
                    "doctorSpecialization" to doctorSpecialization.trim(),
                    "logoImageData" to logoImageData,
                    "address" to address.trim().take(240),
                    "contactNumber" to contactNumber.trim().take(24),
                    "whatsappNumber" to whatsappNumber.trim().take(24),
                    "email" to email.trim().take(120),
                    "workingDays" to cleanWorkingDays,
                    "workingHours" to workingHours.trim().take(100),
                    "clinicInfo" to clinicInfo.trim().take(600),
                    "setupCompleted" to true,
                    "upiId" to upiId.trim(),
                    "upiPayeeName" to upiPayeeName.trim().ifBlank { clinicName.trim() },
                    "upiQrImageData" to upiQrImageData,
                    "minAdvanceInr" to minAdvanceInr,
                    "dailyCapacity" to dailyCapacity,
                    "sundayClosed" to sundayClosed,
                    "staffUids" to mergedStaff,
                    "doctorUids" to mergedDoctors,
                    "receptionistUids" to mergedReception,
                    "updatedAt" to FieldValue.serverTimestamp(),
                )
            ).await()
            syncClinicStaffRoster(
                clinicId = clinicId,
                extraStaffUids = extraStaffUids,
                extraDoctorUids = extraDoctorUids,
                extraReceptionistUids = extraReceptionistUids,
            )
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    override suspend fun updateClinicThemeSettings(
        clinicId: String,
        themeId: String,
    ): Result<Unit> {
        val path = "clinics/$clinicId"
        return try {
            requireUserId()
            require(clinicId.isNotBlank()) { "Clinic ID must not be blank" }
            require(themeId in setOf("teal", "chocolate-citrus", "modern-vibrant", "gold-navy")) {
                "Choose one of the available ClinicQueue themes."
            }
            db.collection("clinics").document(clinicId).update(
                mapOf(
                    "themeId" to themeId,
                    "updatedAt" to FieldValue.serverTimestamp(),
                )
            ).await()
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    override suspend fun updateClinicDriveSettings(
        clinicId: String,
        connected: Boolean,
        email: String,
        folderName: String,
        autoBackup: Boolean,
    ): Result<Unit> {
        val path = "clinics/$clinicId"
        return try {
            requireUserId()
            val updates = mutableMapOf<String, Any>(
                "driveConnected" to connected,
                "driveAccountEmail" to email.trim(),
                "driveFolderName" to folderName.trim(),
                "autoBackupEnabled" to autoBackup,
                "updatedAt" to FieldValue.serverTimestamp(),
            )
            if (!connected) {
                updates["driveLastBackupAt"] = ""
            }
            db.collection("clinics").document(clinicId).update(updates).await()
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    override suspend fun updateWhatsAppSettings(
        clinicId: String,
        enabled: Boolean,
        apiKey: String,
    ): Result<Unit> {
        val path = "clinics/$clinicId"
        return try {
            requireUserId()
            db.collection("clinics").document(clinicId).update(
                mapOf(
                    "whatsappEnabled" to enabled,
                    "whatsappApiKey" to apiKey,
                    "updatedAt" to FieldValue.serverTimestamp(),
                )
            ).await()
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    override suspend fun updateVoiceAlertsSettings(
        clinicId: String,
        enabled: Boolean,
    ): Result<Unit> {
        val path = "clinics/$clinicId"
        return try {
            requireUserId()
            db.collection("clinics").document(clinicId).update(
                mapOf(
                    "voiceAlertsEnabled" to enabled,
                    "updatedAt" to FieldValue.serverTimestamp(),
                )
            ).await()
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    override suspend fun sendCampaign(
        clinicId: String,
        type: String,
        title: String,
        message: String,
    ): Result<String> {
        val path = "clinics/$clinicId/campaigns"
        return try {
            requireUserId()
            val docRef = db.collection("clinics").document(clinicId).collection("campaigns").document()
            val payload = mapOf(
                "clinicId" to clinicId,
                "campaignType" to type,
                "title" to title,
                "messageText" to message,
                "status" to "SENT",
                "sentAt" to QueueBusinessRules.todayIstDateKey(),
                "createdAt" to FieldValue.serverTimestamp(),
            )
            docRef.set(payload).await()
            Result.success(docRef.id)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.CREATE, path)
            Result.failure(e)
        }
    }

    override suspend fun upsertPatientFcmToken(
        clinicId: String,
        fcmToken: String,
        notificationsPermitted: Boolean,
    ): Result<Unit> {
        val path = "clinics/$clinicId/patientTokens"
        return try {
            val uid = requireUserId()
            require(clinicId.isNotBlank() && fcmToken.isNotBlank())
            db.collection("clinics").document(clinicId)
                .collection("patientTokens")
                .document(uid)
                .set(
                    mapOf(
                        "clinicId" to clinicId,
                        "uid" to uid,
                        "fcmToken" to fcmToken,
                        "notificationsPermitted" to notificationsPermitted,
                        "platform" to "ANDROID",
                        "updatedAt" to FieldValue.serverTimestamp(),
                    ),
                    SetOptions.merge()
                )
                .await()
            Result.success(Unit)
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, path)
            Result.failure(e)
        }
    }

    override suspend fun notifyNextPatientsInQueue(
        clinic: Clinic,
        doctor: DoctorProfile?,
        currentApptId: String,
        appointments: List<Appointment>,
    ): Result<List<VoiceAlertLogRecord>> {
        val path = "clinics/${clinic.id}/voiceAlertLogs"
        return try {
            requireUserId()
            if (!clinic.voiceAlertsEnabled) {
                return Result.success(emptyList())
            }
            val queueEventId = "turn_${doctor?.id?.ifBlank { "clinic" } ?: "clinic"}_${currentApptId.ifBlank { "next" }}"
            val waiting = appointments.filter { appt ->
                appt.id != currentApptId &&
                    appt.queueStatusEnum() == QueueStatus.WAITING &&
                    (doctor == null || appt.doctorId.isBlank() || appt.doctorId == doctor.id)
            }
            val nextTwo = QueueBusinessRules.findNextTwoEligiblePatients(waiting)
                .filter { it.voiceAlertEventId != queueEventId }
            if (nextTwo.isEmpty()) return Result.success(emptyList())

            val callableTargets = nextTwo.mapIndexed { idx, appt ->
                mapOf(
                    "appointmentId" to appt.id,
                    "queuePosition" to (idx + 1),
                )
            }
            val data = mapOf(
                "clinicId" to clinic.id,
                "doctorId" to (doctor?.id ?: ""),
                "queueEventId" to queueEventId,
                "targets" to callableTargets,
            )
            val result = Firebase.functions(FUNCTIONS_REGION)
                .getHttpsCallable("sendQueueVoiceAlerts")
                .call(data)
                .await()
                .getData() as? Map<*, *>

            val rawLogs = (result?.get("results") as? List<*>) ?: emptyList<Any>()
            val records = rawLogs.mapNotNull { item ->
                val map = item as? Map<*, *> ?: return@mapNotNull null
                VoiceAlertLogRecord(
                    id = map["logId"]?.toString().orEmpty(),
                    clinicId = clinic.id,
                    appointmentId = map["appointmentId"]?.toString().orEmpty(),
                    doctorId = doctor?.id ?: "",
                    patientName = map["patientName"]?.toString().orEmpty(),
                    mobileNumber = map["mobileNumber"]?.toString().orEmpty(),
                    queueNumber = (map["queueNumber"] as? Number)?.toLong() ?: 0L,
                    queueLabel = map["queueLabel"]?.toString().orEmpty(),
                    queuePosition = (map["queuePosition"] as? Number)?.toInt() ?: 1,
                    announcementText = map["announcementText"]?.toString()
                        ?: "ನಿಮ್ಮ ಸರದಿ ಬಂದಿದೆ, ದಯವಿಟ್ಟು ಸಿದ್ಧರಾಗಿ.",
                    deliveryStatus = map["deliveryStatus"]?.toString() ?: "FAILED",
                    audioPlayedLocally = false,
                    fcmDispatched = (map["fcmDispatched"] as? Boolean) ?: false,
                    timestamp = map["timestamp"]?.toString().orEmpty(),
                )
            }
            Result.success(records)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, path)
            Result.failure(e)
        }
    }

    override suspend fun sendManualPatientVoiceAlert(
        clinic: Clinic,
        appointment: Appointment,
        doctor: DoctorProfile?,
    ): Result<VoiceAlertLogRecord> {
        val path = "clinics/${clinic.id}/voiceAlertLogs"
        return try {
            requireUserId()
            val queueEventId = "manual_${appointment.id}_${System.currentTimeMillis() / 1000L}"
            val data = mapOf(
                "clinicId" to clinic.id,
                "doctorId" to (doctor?.id ?: appointment.doctorId),
                "queueEventId" to queueEventId,
                "targets" to listOf(
                    mapOf(
                        "appointmentId" to appointment.id,
                        "queuePosition" to 1,
                    )
                ),
            )
            val result = Firebase.functions(FUNCTIONS_REGION)
                .getHttpsCallable("sendQueueVoiceAlerts")
                .call(data)
                .await()
                .getData() as? Map<*, *>

            val first = ((result?.get("results") as? List<*>)?.firstOrNull() as? Map<*, *>)
                ?: throw IllegalStateException("Push alert service did not return a delivery record.")
            val record = VoiceAlertLogRecord(
                id = first["logId"]?.toString().orEmpty(),
                clinicId = clinic.id,
                appointmentId = appointment.id,
                doctorId = doctor?.id ?: appointment.doctorId,
                patientName = first["patientName"]?.toString() ?: appointment.patientName,
                mobileNumber = first["mobileNumber"]?.toString() ?: appointment.mobileNumber,
                queueNumber = appointment.queueNumber,
                queueLabel = first["queueLabel"]?.toString() ?: appointment.queueLabel(),
                queuePosition = 1,
                announcementText = first["announcementText"]?.toString()
                    ?: "ನಿಮ್ಮ ಸರದಿ ಬಂದಿದೆ, ದಯವಿಟ್ಟು ಸಿದ್ಧರಾಗಿ.",
                deliveryStatus = first["deliveryStatus"]?.toString() ?: "FAILED",
                audioPlayedLocally = false,
                fcmDispatched = (first["fcmDispatched"] as? Boolean) ?: false,
                timestamp = first["timestamp"]?.toString().orEmpty(),
            )
            Result.success(record)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, path)
            Result.failure(e)
        }
    }

    override suspend fun performDriveBackup(
        clinic: Clinic,
        appointments: List<Appointment>,
        patientRecords: List<PatientProfileRecord>,
        accessToken: String,
    ): Result<com.example.util.DriveBackupResult> {
        val path = "clinics/${clinic.id}"
        return try {
            requireUserId()
            require(clinic.id.isNotBlank())
            require(accessToken.isNotBlank()) { "Connect Google Drive before running a backup." }
            val hierarchyRes = com.example.util.GoogleDriveService.setupClinicFolderHierarchy(
                accessToken = accessToken,
                clinicName = clinic.clinicName
            )
            val hierarchy = hierarchyRes.getOrThrow()

            val backupJson = com.example.util.GoogleDriveService.generatePatientDirectoryBackupJson(
                clinic = clinic,
                patients = patientRecords,
                appointments = appointments
            )
            val backupCsv = com.example.util.GoogleDriveService.generatePatientDirectoryCsv(patientRecords)
            val apptsCsv = com.example.util.GoogleDriveService.generateAppointmentsSummaryCsv(clinic, appointments)
            val villageCsv = com.example.util.GoogleDriveService.generateVillageWiseReportCsv(patientRecords)

            val timestampTag = java.text.SimpleDateFormat("yyyyMMdd_HHmmss", java.util.Locale.US).format(java.util.Date())
            val jsonFileName = "Patient_Directory_Backup_${timestampTag}.json"
            val csvFileName = "Patient_Directory_${timestampTag}.csv"
            val apptReportName = "Appointment_Summary_${timestampTag}.csv"
            val villageReportName = "Village_Distribution_${timestampTag}.csv"

            val jsonUpload = com.example.util.GoogleDriveService.uploadFile(
                accessToken = accessToken,
                folderId = hierarchy.backupsFolderId,
                fileName = jsonFileName,
                mimeType = "application/json",
                contentBytes = backupJson.toByteArray(Charsets.UTF_8)
            ).getOrThrow()

            com.example.util.GoogleDriveService.uploadFile(
                accessToken = accessToken,
                folderId = hierarchy.dataExportsFolderId,
                fileName = jsonFileName,
                mimeType = "application/json",
                contentBytes = backupJson.toByteArray(Charsets.UTF_8)
            )

            com.example.util.GoogleDriveService.uploadFile(
                accessToken = accessToken,
                folderId = hierarchy.backupsFolderId,
                fileName = csvFileName,
                mimeType = "text/csv",
                contentBytes = backupCsv.toByteArray(Charsets.UTF_8)
            )

            com.example.util.GoogleDriveService.uploadFile(
                accessToken = accessToken,
                folderId = hierarchy.appointmentReportsFolderId,
                fileName = apptReportName,
                mimeType = "text/csv",
                contentBytes = apptsCsv.toByteArray(Charsets.UTF_8)
            )

            com.example.util.GoogleDriveService.uploadFile(
                accessToken = accessToken,
                folderId = hierarchy.villageReportsFolderId,
                fileName = villageReportName,
                mimeType = "text/csv",
                contentBytes = villageCsv.toByteArray(Charsets.UTF_8)
            )

            val nowDisplay = java.text.SimpleDateFormat("yyyy-MM-dd HH:mm", java.util.Locale.US).format(java.util.Date())
            db.collection("clinics").document(clinic.id).update(
                mapOf(
                    "driveConnected" to true,
                    "driveFolderName" to hierarchy.rootFolderName,
                    "driveLastBackupAt" to nowDisplay,
                    "updatedAt" to FieldValue.serverTimestamp(),
                )
            ).await()

            Result.success(
                com.example.util.DriveBackupResult(
                    fileId = jsonUpload.id,
                    fileName = jsonUpload.name,
                    timestamp = nowDisplay,
                    viewLink = jsonUpload.webViewLink,
                    patientCount = patientRecords.size,
                    appointmentCount = appointments.size,
                )
            )
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, path)
            Result.failure(e)
        }
    }

    override suspend fun listClinicDriveBackups(
        clinic: Clinic,
        accessToken: String,
    ): Result<List<com.example.util.DriveBackupFileItem>> {
        return try {
            requireUserId()
            require(accessToken.isNotBlank()) { "Connect Google Drive first." }
            val hierarchyRes = com.example.util.GoogleDriveService.setupClinicFolderHierarchy(
                accessToken = accessToken,
                clinicName = clinic.clinicName
            )
            val hierarchy = hierarchyRes.getOrThrow()
            val files = com.example.util.GoogleDriveService.listFolderFiles(accessToken, hierarchy.backupsFolderId).getOrThrow()
            Result.success(files.filter { it.name.endsWith(".json", ignoreCase = true) || it.mimeType.contains("json") })
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    override suspend fun downloadAndValidateDriveBackup(
        clinic: Clinic,
        fileId: String,
        accessToken: String,
    ): Result<com.example.util.DriveRestoreValidation> {
        return try {
            requireUserId()
            require(accessToken.isNotBlank()) { "Connect Google Drive first." }
            val rawJson = com.example.util.GoogleDriveService.downloadFileText(accessToken, fileId).getOrThrow()
            val validation = com.example.util.GoogleDriveService.validateBackupJson(rawJson)
            if (!validation.isValid) {
                return Result.failure(IllegalStateException(validation.errorMessage ?: "Invalid backup JSON."))
            }
            if (validation.clinicId != clinic.id) {
                return Result.failure(
                    IllegalStateException("Clinic isolation check failed: this backup belongs to clinic '${validation.clinicId}', not '${clinic.clinicName}'.")
                )
            }
            Result.success(validation)
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    override suspend fun restoreClinicBackupFromValidation(
        clinic: Clinic,
        validation: com.example.util.DriveRestoreValidation,
    ): Result<Int> {
        val path = "clinics/${clinic.id}/patientDirectory"
        return try {
            val uid = requireUserId()
            require(validation.isValid && validation.clinicId == clinic.id) {
                "Backup does not belong to clinic ${clinic.id}."
            }
            val root = JSONObject(validation.rawJson)
            val patientsArr = root.optJSONArray("patients") ?: JSONArray()
            val clinicRef = db.collection("clinics").document(clinic.id)
            val dirCol = clinicRef.collection("patientDirectory")
            val clinicSnap = clinicRef.get().await()
            val staffUids = (clinicSnap.get("staffUids") as? List<*>)
                ?.mapNotNull { it?.toString()?.takeIf { s -> s.isNotBlank() } }
                ?.takeIf { it.isNotEmpty() } ?: listOf(uid)

            var restoredCount = 0
            val batch = db.batch()
            for (i in 0 until minOf(patientsArr.length(), 400)) {
                val obj = patientsArr.optJSONObject(i) ?: continue
                val mobile = QueueBusinessRules.normalizeMobile(obj.optString("mobileNumber", ""))
                val name = obj.optString("name", "").trim()
                if (mobile.isBlank() || name.isBlank()) continue
                val docId = "pat_$mobile"
                batch.set(
                    dirCol.document(docId),
                    mapOf(
                        "clinicId" to clinic.id,
                        "patientId" to obj.optString("patientId", "PAT-${mobile.takeLast(4)}"),
                        "name" to name.take(80),
                        "mobileNumber" to mobile,
                        "village" to obj.optString("village", "General").take(80),
                        "registrationDate" to obj.optString("registrationDate", ""),
                        "lastVisitDate" to obj.optString("lastVisitDate", ""),
                        "whatsappConsent" to obj.optBoolean("whatsappConsent", true),
                        "whatsappConsentDate" to obj.optString("whatsappConsentDate", ""),
                        "recordStatus" to "ACTIVE",
                        "updatedAt" to FieldValue.serverTimestamp(),
                    ),
                    SetOptions.merge()
                )
                restoredCount++
            }
            val auditRef = clinicRef.collection("auditLogs").document()
            batch.set(
                auditRef,
                mapOf(
                    "clinicId" to clinic.id,
                    "staffUids" to staffUids,
                    "actorUid" to uid,
                    "actorRole" to "ADMIN",
                    "action" to "DRIVE_BACKUP_RESTORED",
                    "targetId" to clinic.id,
                    "details" to "Restored $restoredCount patient directory record(s) from Drive backup (${validation.backupTimestamp})".take(300),
                    "createdAt" to FieldValue.serverTimestamp(),
                )
            )
            batch.commit().await()
            Result.success(restoredCount)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, path)
            Result.failure(e)
        }
    }

    private fun validateOptionalImage(dataUrl: String, maxLen: Int, label: String) {
        if (dataUrl.isBlank()) return
        val validPrefix = dataUrl.startsWith("data:image/jpeg;base64,") ||
            dataUrl.startsWith("data:image/png;base64,") ||
            dataUrl.startsWith("data:image/webp;base64,")
        require(validPrefix && dataUrl.length <= maxLen) {
            "$label is invalid or exceeds maximum size."
        }
    }

    // --- BOOKING & QUEUE ACTIONS ---

    override suspend fun bookOnlineAppointment(
        clinic: Clinic,
        doctor: DoctorProfile,
        operatingDate: String,
        patientName: String,
        mobileNumber: String,
        villageOrTown: String,
        mobileOwnership: MobileOwnership,
        upiAlreadyOpened: Boolean,
    ): Result<BookingOutcome> {
        val clinicId = clinic.id
        val path = "clinics/$clinicId/appointments"
        return try {
            val uid = requireUserId()
            val normalizedMobile = QueueBusinessRules.normalizeMobile(mobileNumber)
            require(doctor.id.matches(Regex("^[A-Za-z0-9_-]{1,128}$"))) { "Select a valid doctor." }
            require(doctor.active) { "The selected doctor is not active for bookings." }
            require(doctor.clinicId == clinicId) { "The selected doctor does not belong to this clinic." }
            require(QueueBusinessRules.isValidDateKey(operatingDate)) { "Invalid appointment date." }
            require(QueueBusinessRules.isValidPatientName(patientName)) { "Enter patient full name (2-80 chars)." }
            require(QueueBusinessRules.isValidIndianMobile(normalizedMobile)) { "Enter a valid 10-digit Indian mobile number." }
            require(QueueBusinessRules.isValidVillageOrTown(villageOrTown)) { "Enter village, town, or place (2-80 chars)." }

            val user = auth.currentUser ?: throw IllegalStateException("Sign in before booking.")
            val token = user.getIdToken(false).await().token
                ?: throw IllegalStateException("Could not obtain Firebase sign-in token.")
            val doctorId = doctor.id
            val payload = JSONObject()
                .put("clinicId", clinicId)
                .put("doctorId", doctorId)
                .put("operatingDate", operatingDate)
                .put("patientName", patientName.trim())
                .put("mobileNumber", normalizedMobile)
                .put("villageOrTown", villageOrTown.trim())
                .put("mobileOwnership", mobileOwnership.name)
                .put("requestId", java.util.UUID.randomUUID().toString())

            val outcome = withContext(Dispatchers.IO) {
                val connection = (URL("$LICENSED_CLINIC_API_BASE_URL/v1/bookings/online").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 15_000
                    readTimeout = 20_000
                    doOutput = true
                    setRequestProperty("Authorization", "Bearer $token")
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("Accept", "application/json")
                }
                try {
                    connection.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
                    val status = connection.responseCode
                    val body = (if (status in 200..299) connection.inputStream else connection.errorStream)
                        ?.bufferedReader()?.use { it.readText() }.orEmpty()
                    if (status !in 200..299) {
                        val code = runCatching { JSONObject(body).optString("error") }.getOrNull().orEmpty()
                        throw IllegalStateException(
                            when (code) {
                                "FORBIDDEN" -> "You are not authorised to book at this clinic."
                                "DOCTOR_UNAVAILABLE" -> "The selected doctor is inactive or unavailable on this date."
                                "DOCTOR_NOT_SCHEDULED" -> "The selected doctor is not scheduled on this date."
                                "DATE_UNAVAILABLE" -> "Online booking is unavailable for this date."
                                "CLINIC_CLOSED_SUNDAY" -> "The clinic is closed on this Sunday."
                                "DAILY_CAPACITY_FULL" -> "Daily queue capacity is full. Please contact reception."
                                "LICENSE_NOT_ACTIVE" -> "The ClinicQueue licence is not active."
                                "UNAUTHENTICATED", "TOKEN_EXPIRED" -> "Your sign-in has expired. Sign in again."
                                else -> code.ifBlank { "Online booking failed (HTTP $status)." }
                            }
                        )
                    }
                    val result = JSONObject(body).getJSONObject("booking")
                    val appointment = Appointment(
                        id = result.optString("appointmentId"),
                        clinicId = clinicId,
                        bookedByUid = uid,
                        operatingDate = operatingDate,
                        queueNumber = result.optLong("queueNumber"),
                        queueLabel = result.optString("queueLabel"),
                        bookingRef = result.optString("bookingRef"),
                        doctorId = doctorId,
                        doctorUid = doctor.uid,
                        doctorName = result.optString("doctorName").takeIf { it.isNotBlank() } ?: doctor.name,
                        doctorSpecialization = result.optString("doctorSpecialization").takeIf { it.isNotBlank() } ?: doctor.specialization,
                        bookingSource = BookingSource.ONLINE.name,
                        patientName = patientName.trim(),
                        mobileNumber = normalizedMobile,
                        villageOrTown = villageOrTown.trim(),
                        mobileOwnership = mobileOwnership.name,
                        queueStatus = QueueStatus.WAITING.name,
                        paymentStatus = PaymentStatus.PENDING.name,
                        paymentMethod = PaymentMethod.NONE.name,
                    )
                    BookingOutcome(appointment = appointment, reusedExisting = result.optBoolean("reused", false))
                } finally {
                    connection.disconnect()
                }
            }
            Result.success(outcome)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.CREATE, path)
            Result.failure(e)
        }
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
    ): Result<BookingOutcome> {
        val path = "clinics/$clinicId/appointments"
        return try {
            val uid = requireUserId()
            val normalizedMobile = QueueBusinessRules.normalizeMobile(mobileNumber)
            require(QueueBusinessRules.isValidDateKey(operatingDate)) { "Invalid operating date." }
            require(QueueBusinessRules.isValidPatientName(patientName)) { "Enter patient full name (2-80 chars)." }
            require(QueueBusinessRules.isValidIndianMobile(normalizedMobile)) { "Enter valid 10-digit mobile number." }
            require(QueueBusinessRules.isValidVillageOrTown(villageOrTown)) { "Enter village/town (2-80 chars)." }
            require(doctorId.matches(Regex("^[A-Za-z0-9_-]{1,128}$"))) { "Select a valid doctor." }
            if (overrideType != OverrideType.NONE) {
                require(overrideReason.trim().length in 3..200) { "Override justification must be at least 3 characters." }
            }
            if (paymentVerifiedNow) {
                require(paymentMethod != PaymentMethod.NONE) { "Select the payment method verified by reception." }
                require(paidAmountInr in 1L..50000L) { "Enter the amount actually received." }
            }

            val user = auth.currentUser ?: throw IllegalStateException("Sign in before registering a walk-in.")
            val token = user.getIdToken(false).await().token
                ?: throw IllegalStateException("Could not obtain Firebase sign-in token.")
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

            val outcome = withContext(Dispatchers.IO) {
                val connection = (URL("$LICENSED_CLINIC_API_BASE_URL/v1/bookings/walk-in").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 15_000
                    readTimeout = 20_000
                    doOutput = true
                    setRequestProperty("Authorization", "Bearer $token")
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("Accept", "application/json")
                }
                try {
                    connection.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
                    val status = connection.responseCode
                    val body = (if (status in 200..299) connection.inputStream else connection.errorStream)
                        ?.bufferedReader()?.use { it.readText() }.orEmpty()
                    if (status !in 200..299) {
                        val code = runCatching { JSONObject(body).optString("error") }.getOrNull().orEmpty()
                        throw IllegalStateException(
                            when (code) {
                                "FORBIDDEN" -> "Only the clinic owner or an authorised receptionist can register walk-ins."
                                "DOCTOR_UNAVAILABLE" -> "The selected doctor is inactive or unavailable."
                                "DOCTOR_NOT_SCHEDULED" -> "The selected doctor is not scheduled on this date."
                                "WALK_IN_OVERRIDE_REQUIRED" -> "The clinic requires an authorised exception for this date or capacity. Refresh and review the reason."
                                "UNNECESSARY_OVERRIDE" -> "The selected override is no longer required. Refresh and try again."
                                "DAILY_CAPACITY_FULL" -> "The clinic's daily capacity is full."
                                "LICENSE_NOT_ACTIVE" -> "The ClinicQueue licence is not active."
                                else -> code.ifBlank { "Walk-in registration failed (HTTP $status)." }
                            }
                        )
                    }
                    val result = JSONObject(body).getJSONObject("booking")
                    val appointment = Appointment(
                        id = result.optString("appointmentId"),
                        clinicId = clinicId,
                        bookedByUid = uid,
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
                        paymentStatus = result.optString("paymentStatus", if (paymentVerifiedNow) PaymentStatus.VERIFIED.name else PaymentStatus.PENDING.name),
                        paymentMethod = result.optString("paymentMethod", if (paymentVerifiedNow) paymentMethod.name else PaymentMethod.NONE.name),
                        paidAmountInr = result.optLong("paidAmountInr", if (paymentVerifiedNow) paidAmountInr else 0L),
                        arrived = result.optBoolean("arrived", result.optString("bookingSource") == BookingSource.WALK_IN.name),
                        overrideUsed = result.optBoolean("overrideUsed", overrideType != OverrideType.NONE),
                        overrideType = result.optString("overrideType", overrideType.name),
                        overrideReason = result.optString("overrideReason", overrideReason.trim()),
                        overrideByUid = result.optString("overrideByUid", if (overrideType != OverrideType.NONE) uid else ""),
                    )
                    BookingOutcome(appointment = appointment, reusedExisting = result.optBoolean("reused", false))
                } finally {
                    connection.disconnect()
                }
            }
            Result.success(outcome)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.CREATE, path)
            Result.failure(e)
        }
    }

    override suspend fun reassignAppointment(
        clinicId: String,
        appointmentId: String,
        doctorId: String,
        operatingDate: String,
        reason: String,
    ): Result<String> {
        val path = "clinics/$clinicId/appointments/$appointmentId"
        return try {
            require(clinicId.matches(Regex("^[A-Za-z0-9_-]{1,128}$"))) { "Invalid clinic." }
            require(appointmentId.matches(Regex("^[A-Za-z0-9_-]{1,128}$"))) { "Invalid appointment." }
            require(doctorId.matches(Regex("^[A-Za-z0-9_-]{1,128}$"))) { "Select a valid destination doctor." }
            require(QueueBusinessRules.isValidDateKey(operatingDate)) { "Enter a valid destination date (YYYY-MM-DD)." }
            require(reason.trim().length in 3..200) { "Enter a reason (3-200 characters)." }
            val user = auth.currentUser ?: throw IllegalStateException("Sign in before reassigning an appointment.")
            val token = user.getIdToken(false).await().token
                ?: throw IllegalStateException("Could not obtain Firebase sign-in token.")
            val payload = JSONObject()
                .put("clinicId", clinicId)
                .put("appointmentId", appointmentId)
                .put("doctorId", doctorId)
                .put("operatingDate", operatingDate)
                .put("reason", reason.trim())
                .put("requestId", java.util.UUID.randomUUID().toString())
            Result.success(withContext(Dispatchers.IO) {
                val connection = (URL("$LICENSED_CLINIC_API_BASE_URL/v1/appointments/reassign").openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 15_000
                    readTimeout = 20_000
                    doOutput = true
                    setRequestProperty("Authorization", "Bearer $token")
                    setRequestProperty("Content-Type", "application/json")
                    setRequestProperty("Accept", "application/json")
                }
                try {
                    connection.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
                    val status = connection.responseCode
                    val body = (if (status in 200..299) connection.inputStream else connection.errorStream)
                        ?.bufferedReader()?.use { it.readText() }.orEmpty()
                    if (status !in 200..299) {
                        val code = runCatching { JSONObject(body).optString("error") }.getOrNull().orEmpty()
                        throw IllegalStateException(
                            when (code) {
                                "FORBIDDEN" -> "Only the clinic owner or an authorised receptionist can reassign appointments."
                                "DOCTOR_UNAVAILABLE" -> "The destination doctor is inactive or unavailable."
                                "DOCTOR_NOT_SCHEDULED" -> "The destination doctor is not scheduled on this date."
                                "DATE_UNAVAILABLE" -> "The clinic is unavailable on the selected date."
                                "CLINIC_CLOSED_SUNDAY" -> "The clinic is closed on this Sunday."
                                "DAILY_CAPACITY_FULL" -> "The clinic's daily capacity is full on the destination date."
                                "APPOINTMENT_UNASSIGNED" -> "This historical appointment has no reliable doctor assignment and cannot be reassigned."
                                "APPOINTMENT_NOT_RESCHEDULABLE" -> "Cancelled, completed or in-consultation appointments cannot be reassigned."
                                "APPOINTMENT_ALREADY_IN_DESTINATION_QUEUE" -> "This appointment is already assigned to that doctor and date."
                                "APPOINTMENT_NOT_FOUND" -> "Appointment not found. Refresh the queue and try again."
                                "LICENSE_NOT_ACTIVE" -> "The ClinicQueue licence is not active."
                                else -> code.ifBlank { "Appointment reassignment failed (HTTP $status)." }
                            }
                        )
                    }
                    val reassignment = JSONObject(body).getJSONObject("reassignment")
                    reassignment.optString("queueLabel").ifBlank {
                        "Reassigned to " + reassignment.optString("doctorName") + " on " + reassignment.optString("operatingDate")
                    }
                } finally {
                    connection.disconnect()
                }
            })
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    override suspend fun markUpiPaymentInitiated(clinicId: String, appointmentId: String): Result<Unit> {
        val path = "clinics/$clinicId/appointments/$appointmentId"
        return try {
            requireUserId()
            db.document(path).update(
                mapOf(
                    "paymentStatus" to PaymentStatus.INITIATED.name,
                    "paymentMethod" to PaymentMethod.UPI.name,
                    "updatedAt" to FieldValue.serverTimestamp(),
                )
            ).await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    override suspend fun cancelOwnAppointment(clinicId: String, appointmentId: String): Result<Unit> {
        val path = "clinics/$clinicId/appointments/$appointmentId"
        return try {
            requireUserId()
            db.document(path).update(
                mapOf(
                    "queueStatus" to QueueStatus.CANCELLED.name,
                    "cancelledAt" to FieldValue.serverTimestamp(),
                    "updatedAt" to FieldValue.serverTimestamp(),
                )
            ).await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    // --- IMMUTABLE DAILY REGISTER CLOSURE (AUDIT-TRAIL ONLY) ---

    override suspend fun recordDailyRegisterClosure(
        clinic: Clinic,
        operatingDate: String,
        appointments: List<Appointment>,
    ): Result<Unit> {
        val path = "clinics/${clinic.id}/auditLogs"
        return try {
            val uid = requireUserId()
            require(QueueBusinessRules.isValidDateKey(operatingDate)) { "Select a valid operating date." }
            require(clinic.hasReceptionAccess(uid)) { "Receptionist access is required to close the Daily Register." }
            val dateAppointments = appointments.filter { it.operatingDate == operatingDate }
            val verified = dateAppointments.filter { it.paymentStatusEnum() == PaymentStatus.VERIFIED }
            val pending = dateAppointments.count {
                it.paymentStatusEnum() == PaymentStatus.PENDING || it.paymentStatusEnum() == PaymentStatus.INITIATED
            }
            val notReceived = dateAppointments.count { it.paymentStatusEnum() == PaymentStatus.NOT_RECEIVED }
            val refunded = dateAppointments.count { it.paymentStatusEnum().isRefundedOrReversed() }
            val unassigned = dateAppointments.count { it.doctorId.isBlank() }
            val details = "Appointments=${dateAppointments.size}; completed=${dateAppointments.count { it.queueStatusEnum() == QueueStatus.COMPLETED }}; cancelled=${dateAppointments.count { it.queueStatusEnum() == QueueStatus.CANCELLED }}; unassignedHistorical=$unassigned; verified=${verified.size}/INR ${verified.sumOf { it.paidAmountInr }}; refunded=$refunded; pending=$pending; notReceived=$notReceived"
            val closureRef = db.collection("clinics").document(clinic.id)
                .collection("auditLogs").document("daily-close-$operatingDate")
            db.runTransaction { transaction ->
                val existingClosure = transaction.get(closureRef)
                check(!existingClosure.exists()) {
                    "The Daily Register for $operatingDate has already been closed. The existing audit record was not changed."
                }
                transaction.set(
                    closureRef,
                    mapOf(
                        "clinicId" to clinic.id,
                        "staffUids" to clinic.staffUids,
                        "actorUid" to uid,
                        "actorRole" to "RECEPTIONIST",
                        "action" to "DAILY_REGISTER_CLOSED",
                        "targetId" to operatingDate,
                        "details" to details.take(300),
                        "createdAt" to FieldValue.serverTimestamp(),
                    )
                )
                true
            }.await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, path)
            Result.failure(e)
        }
    }

    // --- RECEPTIONIST ONLINE VERIFICATION & PAYMENT / REFUND RECORDING ---

    override suspend fun verifyArrivalAndPayment(
        clinic: Clinic,
        appointment: Appointment,
        markArrived: Boolean,
        paymentStatus: PaymentStatus,
        paymentMethod: PaymentMethod,
        paidAmountInr: Long,
        refundedAmountInr: Long = 0L,
        paymentReference: String = "",
    ): Result<Unit> {
        val path = "clinics/${clinic.id}/appointments/${appointment.id}"
        return try {
            val uid = requireUserId()
            val cleanPaid = paidAmountInr.coerceIn(0L, 50000L)
            val cleanRefund = if (paymentStatus.isRefundedOrReversed()) {
                refundedAmountInr.coerceIn(0L, 50000L)
            } else {
                0L
            }
            val cleanRef = paymentReference.trim().take(80)

            val batch = db.batch()
            val apptRef = db.document(path)
            val updates = mutableMapOf<String, Any>(
                "paymentStatus" to paymentStatus.name,
                "paymentMethod" to paymentMethod.name,
                "paidAmountInr" to cleanPaid,
                "refundedAmountInr" to cleanRefund,
                "paymentReference" to cleanRef,
                "paymentUpdatedByUid" to uid,
                "paymentUpdatedAt" to FieldValue.serverTimestamp(),
                "updatedAt" to FieldValue.serverTimestamp(),
            )
            if (appointment.queueStatusEnum() != QueueStatus.COMPLETED &&
                appointment.queueStatusEnum() != QueueStatus.CANCELLED
            ) {
                updates["arrived"] = markArrived
            }
            batch.update(apptRef, updates)

            val auditAction = when (paymentStatus) {
                PaymentStatus.REFUNDED -> "PAYMENT_REFUNDED"
                PaymentStatus.REVERSED -> "PAYMENT_REVERSED"
                else -> "PAYMENT_VERIFIED"
            }
            val auditRef = db.collection("clinics").document(clinic.id).collection("auditLogs").document()
            batch.set(
                auditRef,
                mapOf(
                    "clinicId" to clinic.id,
                    "staffUids" to clinic.staffUids,
                    "actorUid" to uid,
                    "actorRole" to "RECEPTIONIST",
                    "action" to auditAction,
                    "targetId" to appointment.id,
                    "details" to "${appointment.queueLabel()} pay=${paymentStatus.name}/${paymentMethod.name} paid=INR $cleanPaid refund=INR $cleanRefund${if (cleanRef.isNotBlank()) " ref=$cleanRef" else ""}".take(300),
                    "createdAt" to FieldValue.serverTimestamp(),
                )
            )
            batch.commit().await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    // --- DOCTOR LIVE CONSULTATION LIFECYCLE (PER-DOCTOR CHAMBER SYNC) ---

    override suspend fun startConsultationForPatient(
        clinic: Clinic,
        appointment: Appointment,
        previousInChamber: Appointment?,
        doctor: DoctorProfile? = null,
    ): Result<Unit> {
        val path = "clinics/${clinic.id}"
        return try {
            val uid = requireUserId()
            val batch = db.batch()
            val clinicRef = db.collection("clinics").document(clinic.id)
            val apptsCol = clinicRef.collection("appointments")

            if (previousInChamber != null && previousInChamber.id != appointment.id) {
                batch.update(
                    apptsCol.document(previousInChamber.id),
                    mapOf(
                        "queueStatus" to QueueStatus.COMPLETED.name,
                        "completedAt" to FieldValue.serverTimestamp(),
                        "updatedAt" to FieldValue.serverTimestamp(),
                    )
                )
            }

            batch.update(
                apptsCol.document(appointment.id),
                mapOf(
                    "queueStatus" to QueueStatus.IN_CONSULTATION.name,
                    "arrived" to true,
                    "calledAt" to FieldValue.serverTimestamp(),
                    "startedAt" to FieldValue.serverTimestamp(),
                    "updatedAt" to FieldValue.serverTimestamp(),
                )
            )

            if (doctor != null && doctor.id.isNotBlank() && doctor.id != "legacy-primary") {
                batch.update(
                    clinicRef.collection("doctors").document(doctor.id),
                    mapOf(
                        "consultationStatus" to ConsultationStatus.IN_PROGRESS.name,
                        "activeOperatingDate" to appointment.operatingDate,
                        "currentQueueNumber" to appointment.queueNumber,
                        "currentAppointmentId" to appointment.id,
                        "updatedAt" to FieldValue.serverTimestamp(),
                    )
                )
            }

            if (clinic.hasDoctorAccess(uid) && (doctor == null || doctor.id == "legacy-primary" || clinic.doctorUids.size <= 1)) {
                batch.update(
                    clinicRef,
                    mapOf(
                        "consultationStatus" to ConsultationStatus.IN_PROGRESS.name,
                        "activeOperatingDate" to appointment.operatingDate,
                        "currentQueueNumber" to appointment.queueNumber,
                        "currentAppointmentId" to appointment.id,
                        "updatedAt" to FieldValue.serverTimestamp(),
                    )
                )
            }

            val auditRef = clinicRef.collection("auditLogs").document()
            batch.set(
                auditRef,
                mapOf(
                    "clinicId" to clinic.id,
                    "staffUids" to clinic.staffUids,
                    "actorUid" to uid,
                    "actorRole" to "DOCTOR",
                    "action" to "CONSULTATION_STARTED",
                    "targetId" to appointment.id,
                    "details" to "Started ${appointment.queueLabel()} for ${doctor?.name ?: appointment.doctorName.ifBlank { "Doctor" }} (${appointment.operatingDate})".take(300),
                    "createdAt" to FieldValue.serverTimestamp(),
                )
            )

            batch.commit().await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    override suspend fun completeCurrentConsultation(
        clinic: Clinic,
        appointment: Appointment,
        doctor: DoctorProfile? = null,
    ): Result<Unit> {
        val path = "clinics/${clinic.id}/appointments/${appointment.id}"
        return try {
            val uid = requireUserId()
            val batch = db.batch()
            val clinicRef = db.collection("clinics").document(clinic.id)
            batch.update(
                clinicRef.collection("appointments").document(appointment.id),
                mapOf(
                    "queueStatus" to QueueStatus.COMPLETED.name,
                    "completedAt" to FieldValue.serverTimestamp(),
                    "updatedAt" to FieldValue.serverTimestamp(),
                )
            )
            if (doctor != null && doctor.id.isNotBlank() && doctor.id != "legacy-primary" &&
                doctor.currentAppointmentId == appointment.id
            ) {
                batch.update(
                    clinicRef.collection("doctors").document(doctor.id),
                    mapOf(
                        "currentQueueNumber" to 0L,
                        "currentAppointmentId" to "",
                        "updatedAt" to FieldValue.serverTimestamp(),
                    )
                )
            }
            if (clinic.currentAppointmentId == appointment.id && clinic.hasDoctorAccess(uid)) {
                batch.update(
                    clinicRef,
                    mapOf(
                        "currentQueueNumber" to 0L,
                        "currentAppointmentId" to "",
                        "updatedAt" to FieldValue.serverTimestamp(),
                    )
                )
            }
            val auditRef = clinicRef.collection("auditLogs").document()
            batch.set(
                auditRef,
                mapOf(
                    "clinicId" to clinic.id,
                    "staffUids" to clinic.staffUids,
                    "actorUid" to uid,
                    "actorRole" to "DOCTOR",
                    "action" to "CONSULTATION_COMPLETED",
                    "targetId" to appointment.id,
                    "details" to "Completed consultation for ${appointment.queueLabel()} (retained in Daily Register)",
                    "createdAt" to FieldValue.serverTimestamp(),
                )
            )
            batch.commit().await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    override suspend fun updateConsultationSessionState(
        clinic: Clinic,
        newStatus: ConsultationStatus,
        operatingDate: String,
        extendedNote: String? = null,
        doctor: DoctorProfile? = null,
    ): Result<Unit> {
        val path = "clinics/${clinic.id}"
        return try {
            val uid = requireUserId()
            val batch = db.batch()
            val clinicRef = db.collection("clinics").document(clinic.id)
            val updates = mutableMapOf<String, Any>(
                "consultationStatus" to newStatus.name,
                "activeOperatingDate" to operatingDate,
                "updatedAt" to FieldValue.serverTimestamp(),
            )
            if (newStatus == ConsultationStatus.FINISHED || newStatus == ConsultationStatus.NOT_STARTED) {
                updates["currentQueueNumber"] = 0L
                updates["currentAppointmentId"] = ""
            }
            if (extendedNote != null) {
                updates["extendedHoursNote"] = extendedNote.trim().take(120)
            }

            if (doctor != null && doctor.id.isNotBlank() && doctor.id != "legacy-primary") {
                batch.update(clinicRef.collection("doctors").document(doctor.id), updates)
            }
            if (clinic.hasDoctorAccess(uid) && (doctor == null || doctor.id == "legacy-primary" || clinic.doctorUids.size <= 1)) {
                batch.update(clinicRef, updates)
            }

            val action = when (newStatus) {
                ConsultationStatus.PAUSED -> "CONSULTATION_PAUSED"
                ConsultationStatus.IN_PROGRESS -> "CONSULTATION_RESUMED"
                ConsultationStatus.FINISHED -> "CONSULTATION_FINISHED"
                ConsultationStatus.NOT_STARTED -> "CONSULTATION_RESET"
            }
            val auditRef = clinicRef.collection("auditLogs").document()
            batch.set(
                auditRef,
                mapOf(
                    "clinicId" to clinic.id,
                    "staffUids" to clinic.staffUids,
                    "actorUid" to uid,
                    "actorRole" to "DOCTOR",
                    "action" to action,
                    "targetId" to (doctor?.id ?: operatingDate),
                    "details" to "${doctor?.name ?: "Session"} -> ${newStatus.name}${if (!extendedNote.isNullOrBlank()) " ($extendedNote)" else ""}".take(300),
                    "createdAt" to FieldValue.serverTimestamp(),
                )
            )
            batch.commit().await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    override suspend fun markPatientAbsent(
        clinic: Clinic,
        appointment: Appointment,
        actorRole: String,
        doctor: DoctorProfile? = null,
    ): Result<Unit> {
        val path = "clinics/${clinic.id}/appointments/${appointment.id}"
        return try {
            val uid = requireUserId()
            val batch = db.batch()
            val clinicRef = db.collection("clinics").document(clinic.id)
            batch.update(
                clinicRef.collection("appointments").document(appointment.id),
                mapOf(
                    "queueStatus" to QueueStatus.ABSENT.name,
                    "updatedAt" to FieldValue.serverTimestamp(),
                )
            )
            if (doctor != null && doctor.id.isNotBlank() && doctor.id != "legacy-primary" &&
                doctor.currentAppointmentId == appointment.id
            ) {
                batch.update(
                    clinicRef.collection("doctors").document(doctor.id),
                    mapOf(
                        "currentQueueNumber" to 0L,
                        "currentAppointmentId" to "",
                        "updatedAt" to FieldValue.serverTimestamp(),
                    )
                )
            }
            if (clinic.currentAppointmentId == appointment.id && clinic.hasDoctorAccess(uid)) {
                batch.update(
                    clinicRef,
                    mapOf(
                        "currentQueueNumber" to 0L,
                        "currentAppointmentId" to "",
                        "updatedAt" to FieldValue.serverTimestamp(),
                    )
                )
            }
            val auditRef = clinicRef.collection("auditLogs").document()
            batch.set(
                auditRef,
                mapOf(
                    "clinicId" to clinic.id,
                    "staffUids" to clinic.staffUids,
                    "actorUid" to uid,
                    "actorRole" to actorRole,
                    "action" to "ABSENT_MARKED",
                    "targetId" to appointment.id,
                    "details" to "${appointment.queueLabel()} marked absent / missed turn",
                    "createdAt" to FieldValue.serverTimestamp(),
                )
            )
            batch.commit().await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    override suspend fun markAbsentPatientReturned(clinic: Clinic, appointment: Appointment, actorRole: String): Result<Unit> {
        val path = "clinics/${clinic.id}/appointments/${appointment.id}"
        return try {
            val uid = requireUserId()
            val batch = db.batch()
            val clinicRef = db.collection("clinics").document(clinic.id)
            batch.update(
                clinicRef.collection("appointments").document(appointment.id),
                mapOf(
                    "queueStatus" to QueueStatus.WAITING.name,
                    "arrived" to true,
                    "absentReturnPriority" to true,
                    "updatedAt" to FieldValue.serverTimestamp(),
                )
            )
            val auditRef = clinicRef.collection("auditLogs").document()
            batch.set(
                auditRef,
                mapOf(
                    "clinicId" to clinic.id,
                    "staffUids" to clinic.staffUids,
                    "actorUid" to uid,
                    "actorRole" to actorRole,
                    "action" to "ABSENT_RETURNED",
                    "targetId" to appointment.id,
                    "details" to "${appointment.queueLabel()} returned and re-queued with return priority",
                    "createdAt" to FieldValue.serverTimestamp(),
                )
            )
            batch.commit().await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    override suspend fun toggleEmergencyPriority(clinic: Clinic, appointment: Appointment): Result<Unit> {
        val path = "clinics/${clinic.id}/appointments/${appointment.id}"
        return try {
            val uid = requireUserId()
            val nextFlag = !appointment.emergencyPriority
            val batch = db.batch()
            val clinicRef = db.collection("clinics").document(clinic.id)
            batch.update(
                clinicRef.collection("appointments").document(appointment.id),
                mapOf(
                    "emergencyPriority" to nextFlag,
                    "updatedAt" to FieldValue.serverTimestamp(),
                )
            )
            val auditRef = clinicRef.collection("auditLogs").document()
            batch.set(
                auditRef,
                mapOf(
                    "clinicId" to clinic.id,
                    "staffUids" to clinic.staffUids,
                    "actorUid" to uid,
                    "actorRole" to "DOCTOR",
                    "action" to "EMERGENCY_TOGGLED",
                    "targetId" to appointment.id,
                    "details" to "${appointment.queueLabel()} emergencyPriority=$nextFlag",
                    "createdAt" to FieldValue.serverTimestamp(),
                )
            )
            batch.commit().await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    // --- DOCTOR LOCATION & PER-DOCTOR FUTURE AVAILABILITY MANAGEMENT ---

    override suspend fun updateDoctorCurrentLocation(
        clinic: Clinic,
        locationStatus: DoctorLocationStatus,
        doctor: DoctorProfile? = null,
    ): Result<Unit> {
        val path = "clinics/${clinic.id}"
        return try {
            val uid = requireUserId()
            val batch = db.batch()
            val clinicRef = db.collection("clinics").document(clinic.id)
            if (doctor != null && doctor.id.isNotBlank() && doctor.id != "legacy-primary") {
                batch.update(
                    clinicRef.collection("doctors").document(doctor.id),
                    mapOf(
                        "currentLocationStatus" to locationStatus.name,
                        "updatedAt" to FieldValue.serverTimestamp(),
                    )
                )
            }
            if (clinic.hasDoctorAccess(uid) && (doctor == null || doctor.id == "legacy-primary" || clinic.doctorUids.size <= 1)) {
                batch.update(
                    clinicRef,
                    mapOf(
                        "doctorLocationStatus" to locationStatus.name,
                        "updatedAt" to FieldValue.serverTimestamp(),
                    )
                )
            }
            val auditRef = clinicRef.collection("auditLogs").document()
            batch.set(
                auditRef,
                mapOf(
                    "clinicId" to clinic.id,
                    "staffUids" to clinic.staffUids,
                    "actorUid" to uid,
                    "actorRole" to "DOCTOR",
                    "action" to "DOCTOR_LOCATION_UPDATED",
                    "targetId" to (doctor?.id ?: clinic.id),
                    "details" to "${doctor?.name ?: "Doctor"} today status -> ${locationStatus.name}".take(300),
                    "createdAt" to FieldValue.serverTimestamp(),
                )
            )
            batch.commit().await()
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.UPDATE, path)
            Result.failure(e)
        }
    }

    /**
     * Saves future/date-specific availability entries for a specific doctor in `doctorAvailability/{doctorId}__{dateKey}`.
     * Does NOT overwrite today's `currentLocationStatus`.
     */
    override suspend fun saveDoctorAvailabilityPlanRange(
        clinic: Clinic,
        doctor: DoctorProfile,
        startDateKey: String,
        endDateKey: String,
        status: AvailabilityStatus,
        returnDateKey: String,
        note: String,
    ): Result<Int> {
        val path = "clinics/${clinic.id}/doctorAvailability"
        return try {
            val uid = requireUserId()
            require(doctor.id.isNotBlank()) { "Select a valid doctor first." }
            val dates = QueueBusinessRules.expandDateRange(startDateKey, endDateKey)
            require(dates.isNotEmpty()) { "Choose valid start and end dates (YYYY-MM-DD, end >= start)." }
            val cleanReturn = returnDateKey.trim()
            if (cleanReturn.isNotEmpty()) {
                require(QueueBusinessRules.isValidDateKey(cleanReturn)) {
                    "Return date must be YYYY-MM-DD or left blank."
                }
            }
            val cleanNote = note.trim().take(200)
            val groupId = "plan_${System.currentTimeMillis()}"
            val clinicRef = db.collection("clinics").document(clinic.id)
            val availCol = clinicRef.collection("doctorAvailability")

            val existingSet = mutableSetOf<String>()
            for (dateKey in dates) {
                val docId = "${doctor.id}__$dateKey"
                val snap = availCol.document(docId).get().await()
                if (snap.exists()) existingSet.add(dateKey)
            }

            val batch = db.batch()
            for (dateKey in dates) {
                val docId = "${doctor.id}__$dateKey"
                val docRef = availCol.document(docId)
                if (dateKey in existingSet) {
                    batch.update(
                        docRef,
                        mapOf(
                            "status" to status.name,
                            "returnDate" to cleanReturn,
                            "planGroupId" to groupId,
                            "note" to cleanNote,
                            "updatedByUid" to uid,
                            "updatedAt" to FieldValue.serverTimestamp(),
                        )
                    )
                } else {
                    batch.set(
                        docRef,
                        mapOf(
                            "clinicId" to clinic.id,
                            "doctorId" to doctor.id,
                            "dateKey" to dateKey,
                            "status" to status.name,
                            "returnDate" to cleanReturn,
                            "planGroupId" to groupId,
                            "note" to cleanNote,
                            "updatedByUid" to uid,
                            "createdAt" to FieldValue.serverTimestamp(),
                            "updatedAt" to FieldValue.serverTimestamp(),
                        )
                    )
                }
            }

            val auditRef = clinicRef.collection("auditLogs").document()
            batch.set(
                auditRef,
                mapOf(
                    "clinicId" to clinic.id,
                    "staffUids" to clinic.staffUids,
                    "actorUid" to uid,
                    "actorRole" to if (clinic.ownerUid == uid) "ADMIN" else "DOCTOR",
                    "action" to "DOCTOR_AVAILABILITY_SAVED",
                    "targetId" to "${doctor.id}:$startDateKey..$endDateKey",
                    "details" to "${doctor.name} (${doctor.displayCode()}) ${status.name} $startDateKey..$endDateKey${if (cleanReturn.isNotBlank()) " return=$cleanReturn" else ""}".take(300),
                    "createdAt" to FieldValue.serverTimestamp(),
                )
            )
            batch.commit().await()
            Result.success(dates.size)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, path)
            Result.failure(e)
        }
    }

    override suspend fun resetDoctorAvailabilityPlan(
        clinic: Clinic,
        doctor: DoctorProfile,
        dateKeys: List<String>,
    ): Result<Int> {
        val path = "clinics/${clinic.id}/doctorAvailability"
        return try {
            val uid = requireUserId()
            val validKeys = dateKeys.filter { QueueBusinessRules.isValidDateKey(it) }.distinct()
            require(validKeys.isNotEmpty()) { "No saved availability dates selected to reset." }

            val clinicRef = db.collection("clinics").document(clinic.id)
            val availCol = clinicRef.collection("doctorAvailability")
            val batch = db.batch()
            for (dateKey in validKeys) {
                batch.delete(availCol.document("${doctor.id}__$dateKey"))
            }
            val auditRef = clinicRef.collection("auditLogs").document()
            batch.set(
                auditRef,
                mapOf(
                    "clinicId" to clinic.id,
                    "staffUids" to clinic.staffUids,
                    "actorUid" to uid,
                    "actorRole" to if (clinic.ownerUid == uid) "ADMIN" else "DOCTOR",
                    "action" to "DOCTOR_AVAILABILITY_RESET",
                    "targetId" to "${doctor.id}:${validKeys.first()}",
                    "details" to "Reset ${validKeys.size} date(s) for ${doctor.name}: ${validKeys.joinToString(",")}".take(300),
                    "createdAt" to FieldValue.serverTimestamp(),
                )
            )
            batch.commit().await()
            Result.success(validKeys.size)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.DELETE, path)
            Result.failure(e)
        }
    }

    override suspend fun saveAvailabilityPlanRange(
        clinic: Clinic,
        startDateKey: String,
        endDateKey: String,
        status: AvailabilityStatus,
        returnDateKey: String,
        note: String,
    ): Result<Int> {
        val path = "clinics/${clinic.id}/availability"
        return try {
            val uid = requireUserId()
            val dates = QueueBusinessRules.expandDateRange(startDateKey, endDateKey)
            require(dates.isNotEmpty()) { "Choose valid start and end dates (YYYY-MM-DD, end >= start)." }
            val cleanReturn = returnDateKey.trim()
            if (cleanReturn.isNotEmpty()) {
                require(QueueBusinessRules.isValidDateKey(cleanReturn)) {
                    "Return date must be YYYY-MM-DD or left blank."
                }
            }
            val cleanNote = note.trim().take(200)
            val groupId = "plan_${System.currentTimeMillis()}"
            val clinicRef = db.collection("clinics").document(clinic.id)
            val availCol = clinicRef.collection("availability")

            val existingSet = mutableSetOf<String>()
            for (dateKey in dates) {
                val snap = availCol.document(dateKey).get().await()
                if (snap.exists()) existingSet.add(dateKey)
            }

            val batch = db.batch()
            for (dateKey in dates) {
                val docRef = availCol.document(dateKey)
                if (dateKey in existingSet) {
                    batch.update(
                        docRef,
                        mapOf(
                            "status" to status.name,
                            "returnDate" to cleanReturn,
                            "planGroupId" to groupId,
                            "note" to cleanNote,
                            "updatedByUid" to uid,
                            "updatedAt" to FieldValue.serverTimestamp(),
                        )
                    )
                } else {
                    batch.set(
                        docRef,
                        mapOf(
                            "clinicId" to clinic.id,
                            "dateKey" to dateKey,
                            "status" to status.name,
                            "returnDate" to cleanReturn,
                            "planGroupId" to groupId,
                            "note" to cleanNote,
                            "updatedByUid" to uid,
                            "createdAt" to FieldValue.serverTimestamp(),
                            "updatedAt" to FieldValue.serverTimestamp(),
                        )
                    )
                }
            }

            val auditRef = clinicRef.collection("auditLogs").document()
            batch.set(
                auditRef,
                mapOf(
                    "clinicId" to clinic.id,
                    "staffUids" to clinic.staffUids,
                    "actorUid" to uid,
                    "actorRole" to "DOCTOR",
                    "action" to "AVAILABILITY_SAVED",
                    "targetId" to "$startDateKey..$endDateKey",
                    "details" to "Saved ${status.name} for $startDateKey to $endDateKey (return=${cleanReturn.ifBlank { "none" }})",
                    "createdAt" to FieldValue.serverTimestamp(),
                )
            )
            batch.commit().await()
            Result.success(dates.size)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.WRITE, path)
            Result.failure(e)
        }
    }

    override suspend fun resetAvailabilityPlan(
        clinic: Clinic,
        dateKeys: List<String>,
    ): Result<Int> {
        val path = "clinics/${clinic.id}/availability"
        return try {
            val uid = requireUserId()
            val validKeys = dateKeys.filter { QueueBusinessRules.isValidDateKey(it) }.distinct()
            require(validKeys.isNotEmpty()) { "No saved availability dates selected to reset." }

            val clinicRef = db.collection("clinics").document(clinic.id)
            val availCol = clinicRef.collection("availability")
            val batch = db.batch()
            for (dateKey in validKeys) {
                batch.delete(availCol.document(dateKey))
            }
            val auditRef = clinicRef.collection("auditLogs").document()
            batch.set(
                auditRef,
                mapOf(
                    "clinicId" to clinic.id,
                    "staffUids" to clinic.staffUids,
                    "actorUid" to uid,
                    "actorRole" to "DOCTOR",
                    "action" to "AVAILABILITY_RESET",
                    "targetId" to validKeys.first(),
                    "details" to "Server-side reset of ${validKeys.size} availability date(s): ${validKeys.joinToString(",")}",
                    "createdAt" to FieldValue.serverTimestamp(),
                )
            )
            batch.commit().await()
            Result.success(validKeys.size)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            handleFirestoreError(e, OperationType.DELETE, path)
            Result.failure(e)
        }
    }

    private fun logStreamErrorIfSignedIn(
        error: Throwable,
        expectedUid: String,
        op: OperationType,
        path: String,
    ) {
        val firestoreError = generateSequence(error) { it.cause }
            .filterIsInstance<FirebaseFirestoreException>()
            .firstOrNull()
        if (firestoreError == null && error is CancellationException) return
        val exceptionToLog = firestoreError ?: (error as? Exception)
        if (exceptionToLog != null && auth.currentUser?.uid == expectedUid) {
            handleFirestoreError(exceptionToLog, op, path)
        }
    }
}
