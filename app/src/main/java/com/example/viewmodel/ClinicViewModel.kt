package com.example.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.example.data.ClinicRepository
import com.example.domain.AppLanguage
import com.example.domain.AppRole
import com.example.domain.Appointment
import com.example.domain.AuditLog
import com.example.domain.AvailabilityPlan
import com.example.domain.AvailabilityStatus
import com.example.domain.BookingOutcome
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
import com.example.domain.ReceptionistProfile
import com.example.domain.SnapshotData
import com.example.domain.SyncState
import com.example.domain.VoiceAlertLogRecord
import com.google.firebase.firestore.FirebaseFirestoreException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

sealed interface UiState<out T> {
    data object Loading : UiState<Nothing>
    data class Success<T>(val data: T) : UiState<T>
    data class Error(val message: String) : UiState<Nothing>
}

data class FeedbackBanner(
    val message: String,
    val isError: Boolean,
    val id: Long = System.currentTimeMillis(),
)

@OptIn(ExperimentalCoroutinesApi::class)
class ClinicViewModel(
    private val repository: ClinicRepository,
    val currentUserId: String,
    val currentUserEmail: String,
    private val isOnlineFlow: Flow<Boolean> = flowOf(true),
) : ViewModel() {

    private val _selectedLanguage = MutableStateFlow(AppLanguage.ENGLISH)
    val selectedLanguage: StateFlow<AppLanguage> = _selectedLanguage.asStateFlow()

    private val _activeRole = MutableStateFlow(AppRole.PATIENT)
    val activeRole: StateFlow<AppRole> = _activeRole.asStateFlow()

    private val _selectedClinicId = MutableStateFlow<String?>(null)
    val selectedClinicId: StateFlow<String?> = _selectedClinicId.asStateFlow()

    private val _selectedDateKey = MutableStateFlow(QueueBusinessRules.todayIstDateKey())
    val selectedDateKey: StateFlow<String> = _selectedDateKey.asStateFlow()

    private val _lastBookingOutcome = MutableStateFlow<BookingOutcome?>(null)
    val lastBookingOutcome: StateFlow<BookingOutcome?> = _lastBookingOutcome.asStateFlow()

    private val _isBusy = MutableStateFlow(false)
    val isBusy: StateFlow<Boolean> = _isBusy.asStateFlow()

    private val _feedback = MutableStateFlow<FeedbackBanner?>(null)
    val feedback: StateFlow<FeedbackBanner?> = _feedback.asStateFlow()

    private val _isPlatformAdmin = MutableStateFlow(
        currentUserEmail.trim().equals("ezygames1234@gmail.com", ignoreCase = true)
    )
    val isPlatformAdmin: StateFlow<Boolean> = _isPlatformAdmin.asStateFlow()

    private val _retryTick = MutableStateFlow(0)
    private val _snapshotFromCache = MutableStateFlow(false)
    private val _snapshotPendingWrites = MutableStateFlow(false)

    init {
        viewModelScope.launch {
            _isPlatformAdmin.value = repository.isPlatformAdmin(currentUserId, currentUserEmail)
        }
    }

    val isOnline: StateFlow<Boolean> = isOnlineFlow
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), true)

    val syncState: StateFlow<SyncState> = combine(
        isOnline,
        _snapshotFromCache,
        _snapshotPendingWrites,
        _isBusy,
    ) { online, fromCache, pendingWrites, busy ->
        when {
            !online || fromCache -> SyncState.OFFLINE_CACHE
            pendingWrites || busy -> SyncState.SYNCING
            else -> SyncState.LIVE_SYNCED
        }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), SyncState.SYNCING)

    val clinicsState: StateFlow<UiState<List<Clinic>>> = _retryTick
        .flatMapLatest {
            repository.observeActiveClinicsWithMetadata()
                .map<SnapshotData<List<Clinic>>, UiState<List<Clinic>>> { snap ->
                    _snapshotFromCache.value = snap.isFromCache
                    _snapshotPendingWrites.value = snap.hasPendingWrites
                    val list = snap.items
                    if (_selectedClinicId.value == null && list.isNotEmpty()) {
                        _selectedClinicId.value = list.first().id
                    } else if (_selectedClinicId.value != null && list.none { it.id == _selectedClinicId.value } && list.isNotEmpty()) {
                        _selectedClinicId.value = list.first().id
                    }
                    UiState.Success(list)
                }
                .catch { error ->
                    val root = unwrapFirestoreError(error) ?: throw error
                    Log.w(TAG, "Error observing clinics", root)
                    emit(UiState.Error(root.message ?: "Unable to load clinic from server"))
                }
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), UiState.Loading)

    // Single-clinic enforcement: one installation binds to its clinic.
    val selectedClinic: StateFlow<Clinic?> = combine(clinicsState, _selectedClinicId) { state, id ->
        val list = (state as? UiState.Success)?.data.orEmpty()
        list.firstOrNull { it.id == id } ?: list.firstOrNull()
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), null)

    val availabilityPlans: StateFlow<UiState<List<AvailabilityPlan>>> = selectedClinic
        .flatMapLatest { clinic ->
            if (clinic == null) flowOf(UiState.Success(emptyList()))
            else repository.observeAvailability(clinic.id)
                .map<List<AvailabilityPlan>, UiState<List<AvailabilityPlan>>> { UiState.Success(it) }
                .catch { error ->
                    val root = unwrapFirestoreError(error) ?: throw error
                    Log.w(TAG, "Error observing clinic availability", root)
                    emit(UiState.Error(root.message ?: "Unable to load clinic availability"))
                }
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), UiState.Loading)

    val doctorAvailabilityPlans: StateFlow<UiState<List<DoctorAvailabilityPlan>>> = selectedClinic
        .flatMapLatest { clinic ->
            if (clinic == null) flowOf(UiState.Success(emptyList()))
            else repository.observeDoctorAvailability(clinic.id)
                .map<List<DoctorAvailabilityPlan>, UiState<List<DoctorAvailabilityPlan>>> { UiState.Success(it) }
                .catch { error ->
                    val root = unwrapFirestoreError(error) ?: throw error
                    Log.w(TAG, "Error observing doctor availability", root)
                    emit(UiState.Error(root.message ?: "Unable to load doctor schedules"))
                }
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), UiState.Loading)

    val myAppointments: StateFlow<UiState<List<Appointment>>> = selectedClinic
        .flatMapLatest { clinic ->
            if (clinic == null) flowOf(UiState.Success(emptyList()))
            else repository.observeMyAppointments(clinic.id, currentUserId)
                .map<List<Appointment>, UiState<List<Appointment>>> { UiState.Success(it) }
                .catch { error ->
                    val root = unwrapFirestoreError(error) ?: throw error
                    Log.w(TAG, "Error observing patient appointments", root)
                    emit(UiState.Error(root.message ?: "Unable to load your bookings"))
                }
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), UiState.Loading)

    val doctors: StateFlow<UiState<List<DoctorProfile>>> = combine(selectedClinic, _retryTick, _isPlatformAdmin) { clinic, _, isAdmin ->
        clinic to isAdmin
    }
        .flatMapLatest { (clinic, isAdmin) ->
            if (clinic == null) flowOf(UiState.Success(emptyList()))
            else repository.observeDoctors(clinic.id, staffAccess = clinic.hasStaffAccess(currentUserId) || isAdmin)
                .map<List<DoctorProfile>, UiState<List<DoctorProfile>>> { UiState.Success(it) }
                .catch { error ->
                    if (error is CancellationException) throw error
                    Log.w(TAG, "Error observing doctor directory", error)
                    emit(UiState.Error(error.message ?: "Unable to load doctor directory. Check your connection and retry."))
                }
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), UiState.Loading)

    val receptionists: StateFlow<UiState<List<ReceptionistProfile>>> = combine(selectedClinic, _isPlatformAdmin) { clinic, isAdmin ->
        clinic to isAdmin
    }
        .flatMapLatest { (clinic, isAdmin) ->
            if (clinic == null || (!clinic.hasStaffAccess(currentUserId) && !isAdmin)) {
                flowOf(UiState.Success(emptyList()))
            } else {
                repository.observeReceptionists(clinic.id)
                    .map<List<ReceptionistProfile>, UiState<List<ReceptionistProfile>>> { UiState.Success(it) }
                    .catch { error ->
                        val root = unwrapFirestoreError(error) ?: throw error
                        Log.w(TAG, "Error observing receptionists", root)
                        emit(UiState.Error(root.message ?: "Unable to load receptionists"))
                    }
            }
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), UiState.Loading)

    val voiceAlertLogs: StateFlow<UiState<List<VoiceAlertLogRecord>>> = combine(selectedClinic, _isPlatformAdmin) { clinic, isAdmin ->
        Pair(clinic, isAdmin)
    }
        .flatMapLatest { (clinic, isAdmin) ->
            if (clinic == null || (!clinic.hasStaffAccess(currentUserId) && !isAdmin)) {
                flowOf(UiState.Success(emptyList()))
            } else {
                repository.observeVoiceAlertLogs(clinic.id)
                    .map<List<VoiceAlertLogRecord>, UiState<List<VoiceAlertLogRecord>>> { UiState.Success(it) }
                    .catch { error ->
                        val root = unwrapFirestoreError(error) ?: throw error
                        Log.w(TAG, "Error observing voice alert logs", root)
                        emit(UiState.Error(root.message ?: "Unable to load voice alert logs"))
                    }
            }
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), UiState.Loading)

    val patientDirectory: StateFlow<UiState<List<PatientProfileRecord>>> = combine(selectedClinic, _isPlatformAdmin) { clinic, isAdmin ->
        Pair(clinic, isAdmin)
    }
        .flatMapLatest { (clinic, isAdmin) ->
            if (clinic == null || (!clinic.hasStaffAccess(currentUserId) && !isAdmin)) {
                flowOf(UiState.Success(emptyList()))
            } else {
                repository.observePatientDirectory(clinic.id)
                    .map<List<PatientProfileRecord>, UiState<List<PatientProfileRecord>>> { UiState.Success(it) }
                    .catch { error ->
                        val root = unwrapFirestoreError(error) ?: throw error
                        Log.w(TAG, "Error observing patient directory", root)
                        emit(UiState.Error(root.message ?: "Unable to load patient directory"))
                    }
            }
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), UiState.Loading)

    val linkedDoctorProfile: StateFlow<DoctorProfile?> = doctors
        .map { state ->
            val list = (state as? UiState.Success)?.data.orEmpty()
            val cleanEmail = currentUserEmail.trim().lowercase()
            list.firstOrNull {
                it.active && !it.isRemoved && (
                    (it.uid.isNotBlank() && it.uid == currentUserId) ||
                        (cleanEmail.isNotBlank() && it.email.trim().lowercase() == cleanEmail)
                    )
            }
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), null)

    val linkedReceptionistProfile: StateFlow<ReceptionistProfile?> = receptionists
        .map { state ->
            val list = (state as? UiState.Success)?.data.orEmpty()
            val cleanEmail = currentUserEmail.trim().lowercase()
            list.firstOrNull {
                it.active && (
                    (it.uid.isNotBlank() && it.uid == currentUserId) ||
                        (cleanEmail.isNotBlank() && it.email.trim().lowercase() == cleanEmail)
                    )
            }
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), null)

    val hasAdminAccess: StateFlow<Boolean> = combine(selectedClinic, _isPlatformAdmin) { clinic, isAdmin ->
        clinic == null || clinic.ownerUid == currentUserId || isAdmin
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), false)

    val hasReceptionAccess: StateFlow<Boolean> = combine(selectedClinic, _isPlatformAdmin, linkedReceptionistProfile) { clinic, isAdmin, rec ->
        clinic != null && (clinic.hasReceptionAccess(currentUserId) || isAdmin || rec != null)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), false)

    val hasDoctorAccess: StateFlow<Boolean> = combine(selectedClinic, _isPlatformAdmin, linkedDoctorProfile) { clinic, isAdmin, doc ->
        clinic != null && (clinic.hasDoctorAccess(currentUserId) || isAdmin || doc != null)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), false)

    /**
     * Authoritative staff appointment stream:
     * - Owner / Receptionist / Admin -> full clinic appointments
     * - Non-owner Doctor -> ONLY appointments where doctorUid == currentUserId (strict isolation)
     * - Plain Patient -> emptyList()
     */
    val staffAppointments: StateFlow<UiState<List<Appointment>>> = combine(
        selectedClinic,
        hasReceptionAccess,
        hasAdminAccess,
        hasDoctorAccess,
    ) { clinic, canReception, canAdmin, canDoctor ->
        Quad(clinic, canReception, canAdmin, canDoctor)
    }.flatMapLatest { (clinic, canReception, canAdmin, canDoctor) ->
        if (clinic == null) {
            flowOf(UiState.Success(emptyList()))
        } else if (canReception || canAdmin) {
            repository.observeClinicAppointmentsForStaff(clinic.id, currentUserId)
                .map<List<Appointment>, UiState<List<Appointment>>> { UiState.Success(it) }
                .catch { error ->
                    val root = unwrapFirestoreError(error) ?: throw error
                    Log.w(TAG, "Error observing staff queue", root)
                    emit(UiState.Error(root.message ?: "Unable to load clinic queue"))
                }
        } else if (canDoctor) {
            repository.observeClinicAppointmentsForDoctor(clinic.id, currentUserId)
                .map<List<Appointment>, UiState<List<Appointment>>> { UiState.Success(it) }
                .catch { error ->
                    val root = unwrapFirestoreError(error) ?: throw error
                    Log.w(TAG, "Error observing doctor queue", root)
                    emit(UiState.Error(root.message ?: "Unable to load your consultation queue"))
                }
        } else {
            flowOf(UiState.Success(emptyList()))
        }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), UiState.Loading)

    val auditLogs: StateFlow<UiState<List<AuditLog>>> = combine(selectedClinic, _isPlatformAdmin) { clinic, isAdmin ->
        clinic to isAdmin
    }
        .flatMapLatest { (clinic, isAdmin) ->
            if (clinic == null || (!clinic.hasStaffAccess(currentUserId) && !isAdmin)) {
                flowOf(UiState.Success(emptyList()))
            } else {
                repository.observeAuditLogs(clinic.id, currentUserId)
                    .map<List<AuditLog>, UiState<List<AuditLog>>> { UiState.Success(it) }
                    .catch { error ->
                        val root = unwrapFirestoreError(error) ?: throw error
                        Log.w(TAG, "Error observing audit logs", root)
                        emit(UiState.Error(root.message ?: "Unable to load audit logs"))
                    }
            }
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), UiState.Loading)

    // --- UI SELECTION ACTIONS ---

    fun selectLanguage(language: AppLanguage) {
        _selectedLanguage.value = language
    }

    fun selectRole(role: AppRole) {
        _activeRole.value = role
    }

    fun selectClinic(clinicId: String) {
        _selectedClinicId.value = clinicId
        _lastBookingOutcome.value = null
    }

    fun selectDate(dateKey: String) {
        if (QueueBusinessRules.isValidDateKey(dateKey)) {
            _selectedDateKey.value = dateKey
        }
    }

    fun startNewFamilyBooking() {
        _lastBookingOutcome.value = null
    }

    fun clearFeedback() {
        _feedback.value = null
    }

    fun retryConnection() {
        _retryTick.value += 1
    }

    // --- CLINIC ADMIN MUTATIONS ---

    fun createClinic(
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
        doctorDesignation: String = "Consultant",
        doctorQualification: String = "",
        onCreated: () -> Unit = {},
    ) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.createClinic(
                clinicName = clinicName,
                townOrCity = townOrCity,
                doctorName = doctorName,
                doctorSpecialization = doctorSpecialization,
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
            _isBusy.value = false
            result.onSuccess { newClinicId ->
                _selectedClinicId.value = newClinicId
                emitFeedback("Clinic profile created and live on server.", isError = false)
                onCreated()
            }.onFailure { err ->
                emitFeedback(err.message ?: "Failed to create clinic.", isError = true)
            }
        }
    }

    fun updateClinicSettings(
        clinic: Clinic,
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
    ) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.updateClinicSettings(
                clinicId = clinic.id,
                clinicName = clinicName,
                townOrCity = townOrCity,
                doctorName = doctorName,
                doctorSpecialization = doctorSpecialization,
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
                extraStaffUids = extraStaffUids,
                extraDoctorUids = extraDoctorUids,
                extraReceptionistUids = extraReceptionistUids,
                ownerUid = clinic.ownerUid,
            )
            _isBusy.value = false
            result.onSuccess {
                emitFeedback("Clinic profile saved on server.", isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Failed to update clinic profile.", isError = true)
            }
        }
    }

    fun saveDoctor(clinicId: String, doctor: DoctorProfile) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.saveDoctor(clinicId, doctor)
            _isBusy.value = false
            result.onSuccess { id -> emitFeedback("Doctor profile ($id) saved.", isError = false) }
                .onFailure { emitFeedback(it.message ?: "Unable to save doctor profile.", isError = true) }
        }
    }

    fun setDoctorActive(clinicId: String, doctorId: String, active: Boolean) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.setDoctorActive(clinicId, doctorId, active)
            _isBusy.value = false
            result.onSuccess { emitFeedback(if (active) "Doctor activated." else "Doctor deactivated (history preserved).", isError = false) }
                .onFailure { emitFeedback(it.message ?: "Unable to update doctor status.", isError = true) }
        }
    }

    fun removeDoctor(clinicId: String, doctorId: String) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.removeDoctor(clinicId, doctorId)
            _isBusy.value = false
            result.onSuccess {
                emitFeedback("Doctor removed. Doctor number is now available for reuse.", isError = false)
            }.onFailure {
                emitFeedback(it.message ?: "Unable to remove doctor.", isError = true)
            }
        }
    }

    fun saveReceptionist(clinicId: String, receptionist: ReceptionistProfile) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.saveReceptionist(clinicId, receptionist)
            _isBusy.value = false
            result.onSuccess { id -> emitFeedback("Receptionist ($id) saved.", isError = false) }
                .onFailure { emitFeedback(it.message ?: "Unable to save receptionist.", isError = true) }
        }
    }

    fun setReceptionistActive(clinicId: String, receptionistId: String, active: Boolean) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.setReceptionistActive(clinicId, receptionistId, active)
            _isBusy.value = false
            result.onSuccess { emitFeedback(if (active) "Receptionist activated." else "Receptionist deactivated.", isError = false) }
                .onFailure { emitFeedback(it.message ?: "Unable to update receptionist.", isError = true) }
        }
    }

    fun updateClinicTheme(clinic: Clinic, themeId: String) {
        if (_isBusy.value || themeId == clinic.themeId) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.updateClinicThemeSettings(clinic.id, themeId)
            _isBusy.value = false
            result.onSuccess {
                emitFeedback("Clinic theme updated for Android and Patient Portal.", isError = false)
            }.onFailure {
                emitFeedback(it.message ?: "Unable to update clinic theme.", isError = true)
            }
        }
    }

    fun updateClinicDrive(clinic: Clinic, connected: Boolean, email: String, folderName: String, autoBackup: Boolean) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.updateClinicDriveSettings(clinic.id, connected, email, folderName, autoBackup)
            _isBusy.value = false
            result.onSuccess { emitFeedback("Google Drive configuration updated.", isError = false) }
                .onFailure { emitFeedback(it.message ?: "Unable to update Google Drive settings.", isError = true) }
        }
    }

    fun updateWhatsAppSettings(clinic: Clinic, enabled: Boolean, apiKey: String) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.updateWhatsAppSettings(clinic.id, enabled, apiKey)
            _isBusy.value = false
            result.onSuccess { emitFeedback("WhatsApp settings updated.", isError = false) }
                .onFailure { emitFeedback(it.message ?: "Unable to update WhatsApp settings.", isError = true) }
        }
    }

    fun updateVoiceAlerts(clinic: Clinic, enabled: Boolean) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.updateVoiceAlertsSettings(clinic.id, enabled)
            _isBusy.value = false
            result.onSuccess { emitFeedback("Kannada voice readiness alerts ${if (enabled) "enabled" else "disabled"}.", isError = false) }
                .onFailure { emitFeedback(it.message ?: "Unable to update voice alerts.", isError = true) }
        }
    }

    fun sendCampaign(clinic: Clinic, type: String, title: String, message: String) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.sendCampaign(clinic.id, type, title, message)
            _isBusy.value = false
            result.onSuccess { emitFeedback("Campaign sent successfully.", isError = false) }
                .onFailure { emitFeedback(it.message ?: "Unable to send campaign.", isError = true) }
        }
    }

    // --- PATIENT BOOKING & PAYMENT INITIATION ---

    fun confirmOnlineBooking(
        clinic: Clinic,
        doctor: DoctorProfile,
        operatingDate: String,
        patientName: String,
        mobileNumber: String,
        villageOrTown: String,
        mobileOwnership: MobileOwnership,
        upiAlreadyOpened: Boolean,
    ) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.bookOnlineAppointment(
                clinic = clinic,
                doctor = doctor,
                operatingDate = operatingDate,
                patientName = patientName,
                mobileNumber = mobileNumber,
                villageOrTown = villageOrTown,
                mobileOwnership = mobileOwnership,
                upiAlreadyOpened = upiAlreadyOpened,
            )
            _isBusy.value = false
            result.onSuccess { outcome ->
                _lastBookingOutcome.value = outcome
                val msg = if (outcome.reusedExisting) {
                    "Existing booking found: ${outcome.appointment.queueLabel()}"
                } else {
                    "Confirmed! Server issued ${outcome.appointment.queueLabel()}"
                }
                emitFeedback(msg, isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Booking failed. Please check inputs and connection.", isError = true)
            }
        }
    }

    fun markUpiInitiated(clinicId: String, appointmentId: String) {
        viewModelScope.launch {
            repository.markUpiPaymentInitiated(clinicId, appointmentId).onFailure { err ->
                emitFeedback(err.message ?: "Could not update UPI status.", isError = true)
            }
        }
    }

    fun cancelOwnBooking(clinicId: String, appointmentId: String) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.cancelOwnAppointment(clinicId, appointmentId)
            _isBusy.value = false
            result.onSuccess {
                emitFeedback("Appointment cancelled.", isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Could not cancel booking.", isError = true)
            }
        }
    }

    // --- RECEPTIONIST DESK ACTIONS ---

    fun registerWalkIn(
        clinic: Clinic,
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
        onSuccess: (BookingOutcome) -> Unit = {},
    ) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.registerWalkInAppointment(
                clinicId = clinic.id,
                operatingDate = operatingDate,
                patientName = patientName,
                mobileNumber = mobileNumber,
                villageOrTown = villageOrTown,
                mobileOwnership = mobileOwnership,
                paymentMethod = paymentMethod,
                paymentVerifiedNow = paymentVerifiedNow,
                paidAmountInr = paidAmountInr,
                overrideType = overrideType,
                overrideReason = overrideReason,
                doctorId = doctorId,
            )
            _isBusy.value = false
            result.onSuccess { outcome ->
                val note = if (outcome.reusedExisting) {
                    "Existing entry reused: ${outcome.appointment.queueLabel()}"
                } else {
                    "Walk-in registered for ${outcome.appointment.doctorName}: ${outcome.appointment.queueLabel()}"
                }
                emitFeedback(note, isError = false)
                onSuccess(outcome)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Walk-in registration failed.", isError = true)
            }
        }
    }

    fun closeDailyRegister(
        clinic: Clinic,
        operatingDate: String,
        appointments: List<Appointment>,
    ) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.recordDailyRegisterClosure(clinic, operatingDate, appointments)
            _isBusy.value = false
            result.onSuccess {
                emitFeedback("Daily Register closure recorded in the immutable audit trail for $operatingDate.", isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Could not record Daily Register closure.", isError = true)
            }
        }
    }

    fun verifyArrivalAndPayment(
        clinic: Clinic,
        appointment: Appointment,
        markArrived: Boolean,
        paymentStatus: PaymentStatus,
        paymentMethod: PaymentMethod,
        paidAmountInr: Long,
        refundedAmountInr: Long = 0L,
        paymentReference: String = "",
    ) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.verifyArrivalAndPayment(
                clinic = clinic,
                appointment = appointment,
                markArrived = markArrived,
                paymentStatus = paymentStatus,
                paymentMethod = paymentMethod,
                paidAmountInr = paidAmountInr,
                refundedAmountInr = refundedAmountInr,
                paymentReference = paymentReference,
            )
            _isBusy.value = false
            result.onSuccess {
                emitFeedback(
                    "Updated ${appointment.queueLabel()} (${paymentStatus.name}).",
                    isError = false,
                )
            }.onFailure { err ->
                emitFeedback(err.message ?: "Payment/arrival update failed.", isError = true)
            }
        }
    }

    fun reassignAppointment(
        clinic: Clinic,
        appointment: Appointment,
        doctorId: String,
        operatingDate: String,
        reason: String,
    ) {
        if (_isBusy.value) return
        if (appointment.doctorId.isBlank() ||
            appointment.queueStatusEnum().name in setOf("CANCELLED", "COMPLETED", "IN_CONSULTATION")
        ) {
            emitFeedback("This appointment cannot be reassigned.", isError = true)
            return
        }
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.reassignAppointment(
                clinicId = clinic.id,
                appointmentId = appointment.id,
                doctorId = doctorId,
                operatingDate = operatingDate,
                reason = reason,
            )
            _isBusy.value = false
            result.onSuccess { queueLabel ->
                emitFeedback("Appointment reassigned. New queue: $queueLabel", isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Appointment reassignment failed.", isError = true)
            }
        }
    }

    // --- DOCTOR CONSULTATION & AVAILABILITY ACTIONS ---

    fun startConsultation(
        clinic: Clinic,
        target: Appointment,
        currentInChamber: Appointment?,
        doctor: DoctorProfile? = null,
    ) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.startConsultationForPatient(clinic, target, currentInChamber, doctor)
            _isBusy.value = false
            result.onSuccess {
                emitFeedback("In chamber now: ${target.queueLabel()} (${target.patientName})", isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Could not start consultation.", isError = true)
            }
        }
    }

    fun completeConsultation(
        clinic: Clinic,
        current: Appointment,
        doctor: DoctorProfile? = null,
    ) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.completeCurrentConsultation(clinic, current, doctor)
            _isBusy.value = false
            result.onSuccess {
                emitFeedback("${current.queueLabel()} completed and moved to Daily Register.", isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Could not complete consultation.", isError = true)
            }
        }
    }

    fun updateSessionState(
        clinic: Clinic,
        status: ConsultationStatus,
        operatingDate: String,
        extendedNote: String? = null,
        doctor: DoctorProfile? = null,
    ) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.updateConsultationSessionState(clinic, status, operatingDate, extendedNote, doctor)
            _isBusy.value = false
            result.onSuccess {
                emitFeedback("Consultation status updated: ${status.name}", isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Failed to update session status.", isError = true)
            }
        }
    }

    fun markAbsent(
        clinic: Clinic,
        appointment: Appointment,
        actorRole: String,
        doctor: DoctorProfile? = null,
    ) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.markPatientAbsent(clinic, appointment, actorRole, doctor)
            _isBusy.value = false
            result.onSuccess {
                emitFeedback("${appointment.queueLabel()} marked absent.", isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Failed to mark absent.", isError = true)
            }
        }
    }

    fun markAbsentReturned(clinic: Clinic, appointment: Appointment, actorRole: String) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.markAbsentPatientReturned(clinic, appointment, actorRole)
            _isBusy.value = false
            result.onSuccess {
                emitFeedback("${appointment.queueLabel()} re-queued with return priority.", isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Failed to re-queue patient.", isError = true)
            }
        }
    }

    fun toggleEmergency(clinic: Clinic, appointment: Appointment) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.toggleEmergencyPriority(clinic, appointment)
            _isBusy.value = false
            result.onSuccess {
                emitFeedback("Updated priority for ${appointment.queueLabel()}.", isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Failed to update emergency priority.", isError = true)
            }
        }
    }

    fun updateDoctorLocation(
        clinic: Clinic,
        location: DoctorLocationStatus,
        doctor: DoctorProfile? = null,
    ) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.updateDoctorCurrentLocation(clinic, location, doctor)
            _isBusy.value = false
            result.onSuccess {
                emitFeedback("Doctor status saved on server: ${location.name}", isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Failed to update doctor status.", isError = true)
            }
        }
    }

    fun saveDoctorAvailabilityPlan(
        clinic: Clinic,
        doctor: DoctorProfile,
        startDateKey: String,
        endDateKey: String,
        status: AvailabilityStatus,
        returnDateKey: String,
        note: String,
    ) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.saveDoctorAvailabilityPlanRange(
                clinic = clinic,
                doctor = doctor,
                startDateKey = startDateKey,
                endDateKey = endDateKey,
                status = status,
                returnDateKey = returnDateKey,
                note = note,
            )
            _isBusy.value = false
            result.onSuccess { count ->
                emitFeedback("Saved ${doctor.name} availability for $count date(s).", isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Failed to save doctor availability.", isError = true)
            }
        }
    }

    fun resetDoctorAvailabilityPlan(
        clinic: Clinic,
        doctor: DoctorProfile,
        dateKeys: List<String>,
    ) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.resetDoctorAvailabilityPlan(clinic, doctor, dateKeys)
            _isBusy.value = false
            result.onSuccess { count ->
                emitFeedback("Reset $count date(s) for ${doctor.name}.", isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Reset failed.", isError = true)
            }
        }
    }

    fun saveFutureAvailabilityPlan(
        clinic: Clinic,
        startDateKey: String,
        endDateKey: String,
        status: AvailabilityStatus,
        returnDateKey: String,
        note: String,
    ) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.saveAvailabilityPlanRange(
                clinic = clinic,
                startDateKey = startDateKey,
                endDateKey = endDateKey,
                status = status,
                returnDateKey = returnDateKey,
                note = note,
            )
            _isBusy.value = false
            result.onSuccess { count ->
                emitFeedback("Server confirmed: saved availability plan for $count date(s).", isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Server rejected availability plan.", isError = true)
            }
        }
    }

    fun resetAvailabilityPlan(clinic: Clinic, dateKeys: List<String>) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.resetAvailabilityPlan(clinic, dateKeys)
            _isBusy.value = false
            result.onSuccess { count ->
                emitFeedback("Server confirmed: reset $count availability date(s).", isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Server reset failed.", isError = true)
            }
        }
    }

    fun syncPatientFcmToken(clinicId: String, fcmToken: String, notificationsPermitted: Boolean) {
        viewModelScope.launch {
            repository.upsertPatientFcmToken(clinicId, fcmToken, notificationsPermitted)
                .onFailure { err -> Log.w(TAG, "FCM token registration skipped/failed", err) }
        }
    }

    fun notifyNextPatientsInQueue(
        clinic: Clinic,
        doctor: DoctorProfile?,
        currentApptId: String,
        appointments: List<Appointment>,
    ) {
        viewModelScope.launch {
            val result = repository.notifyNextPatientsInQueue(clinic, doctor, currentApptId, appointments)
            result.onSuccess { logs ->
                val sentCount = logs.count { it.fcmDispatched }
                val missingDeviceCount = logs.count { it.deliveryStatus == "NO_REGISTERED_DEVICE" }
                when {
                    sentCount > 0 && missingDeviceCount > 0 ->
                        emitFeedback("Sent Kannada alert push to $sentCount device(s); $missingDeviceCount patient(s) have no registered device.", isError = false)
                    sentCount > 0 ->
                        emitFeedback("Kannada alert push dispatched to next $sentCount patient phone(s).", isError = false)
                    missingDeviceCount > 0 ->
                        emitFeedback("Alert logged, but next $missingDeviceCount patient(s) have no registered ClinicQueue app device.", isError = true)
                }
            }.onFailure { err ->
                Log.w(TAG, "Failed to dispatch voice alerts to next patients", err)
                emitFeedback(err.message ?: "Failed to dispatch patient push alerts.", isError = true)
            }
        }
    }

    fun sendManualPatientVoiceAlert(
        clinic: Clinic,
        appointment: Appointment,
        doctor: DoctorProfile?,
    ) {
        viewModelScope.launch {
            val result = repository.sendManualPatientVoiceAlert(clinic, appointment, doctor)
            result.onSuccess { record ->
                if (record.fcmDispatched) {
                    emitFeedback("Push voice alert sent to ${appointment.patientName} (${appointment.queueLabel()})", isError = false)
                } else {
                    emitFeedback("Alert logged for ${appointment.patientName}, but device FCM token is missing (${record.deliveryStatus}).", isError = true)
                }
            }.onFailure { err ->
                emitFeedback(err.message ?: "Failed to send voice alert", isError = true)
            }
        }
    }

    fun performDriveBackup(
        clinic: Clinic,
        appointments: List<Appointment>,
        patientRecords: List<PatientProfileRecord>,
        accessToken: String,
        onResult: ((Result<com.example.util.DriveBackupResult>) -> Unit)? = null,
    ) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val result = repository.performDriveBackup(clinic, appointments, patientRecords, accessToken)
            _isBusy.value = false
            result.onSuccess { res ->
                emitFeedback("Backup uploaded to Drive! File: ${res.fileName}", isError = false)
                onResult?.invoke(result)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Google Drive backup failed", isError = true)
                onResult?.invoke(result)
            }
        }
    }

    fun listClinicDriveBackups(
        clinic: Clinic,
        accessToken: String,
        onResult: (Result<List<com.example.util.DriveBackupFileItem>>) -> Unit,
    ) {
        viewModelScope.launch {
            val res = repository.listClinicDriveBackups(clinic, accessToken)
            onResult(res)
        }
    }

    fun validateDriveRestoreFile(
        clinic: Clinic,
        fileId: String,
        accessToken: String,
        onResult: (Result<com.example.util.DriveRestoreValidation>) -> Unit,
    ) {
        viewModelScope.launch {
            val res = repository.downloadAndValidateDriveBackup(clinic, fileId, accessToken)
            onResult(res)
        }
    }

    fun confirmDriveBackupRestore(
        clinic: Clinic,
        validation: com.example.util.DriveRestoreValidation,
        onResult: (Result<Int>) -> Unit = {},
    ) {
        if (_isBusy.value) return
        viewModelScope.launch {
            _isBusy.value = true
            val res = repository.restoreClinicBackupFromValidation(clinic, validation)
            _isBusy.value = false
            res.onSuccess { count ->
                emitFeedback("Restored $count patient record(s) from Drive backup for ${clinic.clinicName}.", isError = false)
            }.onFailure { err ->
                emitFeedback(err.message ?: "Drive backup restore failed.", isError = true)
            }
            onResult(res)
        }
    }

    private fun emitFeedback(message: String, isError: Boolean) {
        _feedback.value = FeedbackBanner(message = message, isError = isError)
    }

    private fun unwrapFirestoreError(error: Throwable): Throwable? {
        val firestoreError = generateSequence(error) { it.cause }
            .filterIsInstance<FirebaseFirestoreException>()
            .firstOrNull()
        if (firestoreError == null && error is CancellationException) return null
        return firestoreError ?: error
    }

    private data class Quad<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)

    private companion object {
        const val TAG = "ClinicViewModel"
        const val STOP_TIMEOUT_MS = 5000L
    }
}
