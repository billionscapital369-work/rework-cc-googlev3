package com.example.data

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
import com.example.domain.ReceptionistProfile
import com.example.domain.SnapshotData
import com.example.domain.VoiceAlertLogRecord
import com.example.util.DriveBackupFileItem
import com.example.util.DriveBackupResult
import com.example.util.DriveRestoreValidation
import kotlinx.coroutines.flow.Flow

interface ClinicDataSource {
    suspend fun isPlatformAdmin(uid: String, email: String): Boolean

    fun observeActiveClinicsWithMetadata(): Flow<SnapshotData<List<Clinic>>>
    fun observeVoiceAlertLogs(clinicId: String): Flow<List<VoiceAlertLogRecord>>
    fun observePatientDirectory(clinicId: String): Flow<List<PatientProfileRecord>>
    fun observeActiveClinics(): Flow<List<Clinic>>
    fun observeAvailability(clinicId: String): Flow<List<AvailabilityPlan>>
    fun observeDoctorAvailability(clinicId: String): Flow<List<DoctorAvailabilityPlan>>
    fun observeMyAppointments(clinicId: String, userId: String): Flow<List<Appointment>>
    fun observeClinicAppointmentsForStaff(clinicId: String, staffUid: String): Flow<List<Appointment>>
    fun observeClinicAppointmentsForDoctor(clinicId: String, doctorUid: String): Flow<List<Appointment>>
    fun observeDoctors(clinicId: String, staffAccess: Boolean): Flow<List<DoctorProfile>>
    fun observeReceptionists(clinicId: String): Flow<List<ReceptionistProfile>>
    fun observeAuditLogs(clinicId: String, staffUid: String): Flow<List<AuditLog>>

    suspend fun saveDoctor(clinicId: String, doctor: DoctorProfile): Result<String>
    suspend fun setDoctorActive(clinicId: String, doctorId: String, active: Boolean): Result<Unit>
    suspend fun removeDoctor(clinicId: String, doctorId: String): Result<Unit>
    suspend fun saveReceptionist(clinicId: String, receptionist: ReceptionistProfile): Result<String>
    suspend fun setReceptionistActive(clinicId: String, receptionistId: String, active: Boolean): Result<Unit>

    suspend fun createClinic(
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
    ): Result<String>

    suspend fun updateClinicSettings(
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
    ): Result<Unit>

    suspend fun updateClinicThemeSettings(clinicId: String, themeId: String): Result<Unit>

    suspend fun updateClinicDriveSettings(
        clinicId: String,
        connected: Boolean,
        email: String,
        folderName: String,
        autoBackup: Boolean,
    ): Result<Unit>

    suspend fun updateWhatsAppSettings(clinicId: String, enabled: Boolean, apiKey: String): Result<Unit>
    suspend fun updateVoiceAlertsSettings(clinicId: String, enabled: Boolean): Result<Unit>
    suspend fun sendCampaign(clinicId: String, type: String, title: String, message: String): Result<String>

    suspend fun upsertPatientFcmToken(
        clinicId: String,
        fcmToken: String,
        notificationsPermitted: Boolean,
    ): Result<Unit>

    suspend fun notifyNextPatientsInQueue(
        clinic: Clinic,
        doctor: DoctorProfile?,
        currentApptId: String,
        appointments: List<Appointment>,
    ): Result<List<VoiceAlertLogRecord>>

    suspend fun sendManualPatientVoiceAlert(
        clinic: Clinic,
        appointment: Appointment,
        doctor: DoctorProfile?,
    ): Result<VoiceAlertLogRecord>

    suspend fun performDriveBackup(
        clinic: Clinic,
        appointments: List<Appointment>,
        patientRecords: List<PatientProfileRecord>,
        accessToken: String,
    ): Result<DriveBackupResult>

    suspend fun listClinicDriveBackups(clinic: Clinic, accessToken: String): Result<List<DriveBackupFileItem>>

    suspend fun downloadAndValidateDriveBackup(
        clinic: Clinic,
        fileId: String,
        accessToken: String,
    ): Result<DriveRestoreValidation>

    suspend fun restoreClinicBackupFromValidation(
        clinic: Clinic,
        validation: DriveRestoreValidation,
    ): Result<Int>

    suspend fun bookOnlineAppointment(
        clinic: Clinic,
        doctor: DoctorProfile,
        operatingDate: String,
        patientName: String,
        mobileNumber: String,
        villageOrTown: String,
        mobileOwnership: MobileOwnership,
        upiAlreadyOpened: Boolean,
    ): Result<BookingOutcome>

    suspend fun registerWalkInAppointment(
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
    ): Result<BookingOutcome>

    suspend fun reassignAppointment(
        clinicId: String,
        appointmentId: String,
        doctorId: String,
        operatingDate: String,
        reason: String,
    ): Result<String>

    suspend fun markUpiPaymentInitiated(clinicId: String, appointmentId: String): Result<Unit>
    suspend fun cancelOwnAppointment(clinicId: String, appointmentId: String): Result<Unit>

    suspend fun recordDailyRegisterClosure(
        clinic: Clinic,
        operatingDate: String,
        appointments: List<Appointment>,
    ): Result<Unit>

    suspend fun verifyArrivalAndPayment(
        clinic: Clinic,
        appointment: Appointment,
        markArrived: Boolean,
        paymentStatus: PaymentStatus,
        paymentMethod: PaymentMethod,
        paidAmountInr: Long,
        refundedAmountInr: Long = 0L,
        paymentReference: String = "",
    ): Result<Unit>

    suspend fun startConsultationForPatient(
        clinic: Clinic,
        appointment: Appointment,
        previousInChamber: Appointment?,
        doctor: DoctorProfile? = null,
    ): Result<Unit>

    suspend fun completeCurrentConsultation(
        clinic: Clinic,
        appointment: Appointment,
        doctor: DoctorProfile? = null,
    ): Result<Unit>

    suspend fun updateConsultationSessionState(
        clinic: Clinic,
        newStatus: ConsultationStatus,
        operatingDate: String,
        extendedNote: String? = null,
        doctor: DoctorProfile? = null,
    ): Result<Unit>

    suspend fun markPatientAbsent(
        clinic: Clinic,
        appointment: Appointment,
        actorRole: String,
        doctor: DoctorProfile? = null,
    ): Result<Unit>

    suspend fun markAbsentPatientReturned(
        clinic: Clinic,
        appointment: Appointment,
        actorRole: String,
    ): Result<Unit>

    suspend fun toggleEmergencyPriority(clinic: Clinic, appointment: Appointment): Result<Unit>

    suspend fun updateDoctorCurrentLocation(
        clinic: Clinic,
        locationStatus: DoctorLocationStatus,
        doctor: DoctorProfile? = null,
    ): Result<Unit>

    suspend fun saveDoctorAvailabilityPlanRange(
        clinic: Clinic,
        doctor: DoctorProfile,
        startDateKey: String,
        endDateKey: String,
        status: AvailabilityStatus,
        returnDateKey: String,
        note: String,
    ): Result<Int>

    suspend fun resetDoctorAvailabilityPlan(
        clinic: Clinic,
        doctor: DoctorProfile,
        dateKeys: List<String>,
    ): Result<Int>

    suspend fun saveAvailabilityPlanRange(
        clinic: Clinic,
        startDateKey: String,
        endDateKey: String,
        status: AvailabilityStatus,
        returnDateKey: String,
        note: String,
    ): Result<Int>

    suspend fun resetAvailabilityPlan(clinic: Clinic, dateKeys: List<String>): Result<Int>
}
