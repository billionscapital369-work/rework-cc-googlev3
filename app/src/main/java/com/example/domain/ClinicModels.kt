package com.example.domain

import androidx.annotation.Keep
import com.google.firebase.Timestamp
import com.google.firebase.firestore.DocumentId
import com.google.firebase.firestore.IgnoreExtraProperties
import com.google.firebase.firestore.PropertyName
import com.google.firebase.firestore.ServerTimestamp

enum class AppRole {
    PATIENT,
    DOCTOR,
    RECEPTIONIST,
    ADMIN,
}

enum class AppLanguage(val shortLabel: String) {
    ENGLISH("EN"),
    KANNADA("ಕನ್ನಡ"),
    HINDI("हिन्दी"),
    MARATHI("मराठी"),
}

enum class DoctorLocationStatus {
    IN_CLINIC,
    IN_TOWN,
    AVAILABLE_FOR_BOOKINGS,
    OUT_OF_TOWN,
    UNAVAILABLE,
    ON_LEAVE,
    TEMPORARILY_UNAVAILABLE,
    NOT_UPDATED;

    fun isBookable(): Boolean =
        this == IN_CLINIC || this == IN_TOWN || this == AVAILABLE_FOR_BOOKINGS

    companion object {
        fun safeParse(raw: String?): DoctorLocationStatus =
            entries.firstOrNull { it.name == raw } ?: NOT_UPDATED
    }
}

enum class ConsultationStatus {
    NOT_STARTED,
    IN_PROGRESS,
    PAUSED,
    FINISHED;

    companion object {
        fun safeParse(raw: String?): ConsultationStatus =
            entries.firstOrNull { it.name == raw } ?: NOT_STARTED
    }
}

enum class AvailabilityStatus {
    IN_CLINIC,
    IN_TOWN,
    AVAILABLE_FOR_BOOKINGS,
    OUT_OF_TOWN,
    UNAVAILABLE,
    ON_LEAVE,
    TEMPORARILY_UNAVAILABLE,
    HOSPITAL_CLOSED;

    fun isBookable(): Boolean =
        this == IN_CLINIC || this == IN_TOWN || this == AVAILABLE_FOR_BOOKINGS

    companion object {
        fun safeParse(raw: String?): AvailabilityStatus =
            entries.firstOrNull { it.name == raw } ?: IN_TOWN
    }
}

enum class BookingSource {
    ONLINE,
    WALK_IN;

    companion object {
        fun safeParse(raw: String?): BookingSource =
            entries.firstOrNull { it.name == raw } ?: ONLINE
    }
}

enum class MobileOwnership {
    PATIENT_OWN,
    FAMILY_MEMBER;

    companion object {
        fun safeParse(raw: String?): MobileOwnership =
            entries.firstOrNull { it.name == raw } ?: PATIENT_OWN
    }
}

enum class QueueStatus {
    WAITING,
    IN_CONSULTATION,
    COMPLETED,
    ABSENT,
    CANCELLED;

    companion object {
        fun safeParse(raw: String?): QueueStatus =
            entries.firstOrNull { it.name == raw } ?: WAITING
    }
}

enum class PaymentStatus {
    PENDING,
    INITIATED,
    VERIFIED,
    NOT_RECEIVED,
    REFUNDED,
    REVERSED;

    fun isRefundedOrReversed(): Boolean = this == REFUNDED || this == REVERSED

    companion object {
        fun safeParse(raw: String?): PaymentStatus =
            entries.firstOrNull { it.name == raw } ?: PENDING
    }
}

enum class PaymentMethod {
    NONE,
    UPI,
    CASH;

    companion object {
        fun safeParse(raw: String?): PaymentMethod =
            entries.firstOrNull { it.name == raw } ?: NONE
    }
}

enum class OverrideType {
    NONE,
    WEEKDAY_CAPACITY,
    SUNDAY_HOLIDAY,
    OUT_OF_TOWN_EXCEPTION;

    companion object {
        fun safeParse(raw: String?): OverrideType =
            entries.firstOrNull { it.name == raw } ?: NONE
    }
}

@Keep
@IgnoreExtraProperties
data class Clinic(
    @DocumentId val id: String = "",
    val ownerUid: String = "",
    val staffUids: List<String> = emptyList(),
    val doctorUids: List<String> = emptyList(),
    val receptionistUids: List<String> = emptyList(),
    val active: Boolean = true,
    val themeId: String = "teal",
    val clinicName: String = "",
    val townOrCity: String = "",
    val doctorName: String = "",
    val doctorSpecialization: String = "",
    val logoImageData: String = "",
    val address: String = "",
    val contactNumber: String = "",
    val whatsappNumber: String = "",
    val email: String = "",
    val workingDays: List<Int> = listOf(1, 2, 3, 4, 5, 6),
    val workingHours: String = "09:00 AM - 07:00 PM",
    val clinicInfo: String = "",
    val setupCompleted: Boolean = true,
    val upiId: String = "",
    val upiPayeeName: String = "",
    val upiQrImageData: String = "",
    val minAdvanceInr: Long = 100L,
    val dailyCapacity: Long = 40L,
    val sundayClosed: Boolean = true,
    val doctorLocationStatus: String = DoctorLocationStatus.IN_CLINIC.name,
    val consultationStatus: String = ConsultationStatus.NOT_STARTED.name,
    val activeOperatingDate: String = "",
    val currentQueueNumber: Long = 0L,
    val currentAppointmentId: String = "",
    val extendedHoursNote: String = "",
    val driveConnected: Boolean = false,
    val driveAccountEmail: String = "",
    val driveFolderName: String = "",
    val driveLastBackupAt: String = "",
    val autoBackupEnabled: Boolean = true,
    val whatsappEnabled: Boolean = false,
    val whatsappApiKey: String = "",
    val voiceAlertsEnabled: Boolean = true,
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null,
) {
    fun locationEnum(): DoctorLocationStatus = DoctorLocationStatus.safeParse(doctorLocationStatus)
    fun consultationEnum(): ConsultationStatus = ConsultationStatus.safeParse(consultationStatus)
    fun hasStaffAccess(uid: String): Boolean = uid == ownerUid || uid in staffUids
    fun hasDoctorAccess(uid: String): Boolean = uid == ownerUid || uid in doctorUids
    fun hasReceptionAccess(uid: String): Boolean = uid == ownerUid || uid in receptionistUids
}

@Keep
@IgnoreExtraProperties
data class AvailabilityPlan(
    @DocumentId val id: String = "",
    val clinicId: String = "",
    val dateKey: String = "",
    val status: String = AvailabilityStatus.IN_TOWN.name,
    val returnDate: String = "",
    val planGroupId: String = "",
    val note: String = "",
    val updatedByUid: String = "",
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null,
) {
    fun statusEnum(): AvailabilityStatus = AvailabilityStatus.safeParse(status)
}

@Keep
@IgnoreExtraProperties
data class DoctorAvailabilityPlan(
    @DocumentId val id: String = "",
    val clinicId: String = "",
    val doctorId: String = "",
    val dateKey: String = "",
    val status: String = AvailabilityStatus.IN_CLINIC.name,
    val returnDate: String = "",
    val planGroupId: String = "",
    val note: String = "",
    val updatedByUid: String = "",
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null,
) {
    fun statusEnum(): AvailabilityStatus = AvailabilityStatus.safeParse(status)
}

@Keep
@IgnoreExtraProperties
data class Appointment(
    @DocumentId val id: String = "",
    val clinicId: String = "",
    val bookedByUid: String = "",
    val staffUids: List<String> = emptyList(),
    val operatingDate: String = "",
    val queueNumber: Long = 0L,
    val queueLabel: String = "",
    val bookingRef: String = "",
    val doctorId: String = "",
    val doctorUid: String = "",
    val doctorName: String = "",
    val doctorSpecialization: String = "",
    val bookingSource: String = BookingSource.ONLINE.name,
    val patientName: String = "",
    val mobileNumber: String = "",
    val villageOrTown: String = "",
    val mobileOwnership: String = MobileOwnership.PATIENT_OWN.name,
    val queueStatus: String = QueueStatus.WAITING.name,
    val paymentStatus: String = PaymentStatus.PENDING.name,
    val paymentMethod: String = PaymentMethod.NONE.name,
    val advanceAmountInr: Long = 0L,
    val paidAmountInr: Long = 0L,
    val refundedAmountInr: Long = 0L,
    val paymentReference: String = "",
    val paymentUpdatedByUid: String = "",
    @ServerTimestamp val paymentUpdatedAt: Timestamp? = null,
    val arrived: Boolean = false,
    val emergencyPriority: Boolean = false,
    val absentReturnPriority: Boolean = false,
    val overrideUsed: Boolean = false,
    val overrideType: String = OverrideType.NONE.name,
    val overrideReason: String = "",
    val overrideByUid: String = "",
    val idempotencyKey: String = "",
    @ServerTimestamp val lastVoiceAlertAt: Timestamp? = null,
    val voiceAlertPosition: Int = 0,
    val voiceAlertEventId: String = "",
    @ServerTimestamp val calledAt: Timestamp? = null,
    @ServerTimestamp val startedAt: Timestamp? = null,
    @ServerTimestamp val completedAt: Timestamp? = null,
    @ServerTimestamp val cancelledAt: Timestamp? = null,
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null,
) {
    fun queueLabel(): String = queueLabel.ifBlank { "Q-$queueNumber" }
    fun sourceEnum(): BookingSource = BookingSource.safeParse(bookingSource)
    fun ownershipEnum(): MobileOwnership = MobileOwnership.safeParse(mobileOwnership)
    fun queueStatusEnum(): QueueStatus = QueueStatus.safeParse(queueStatus)
    fun paymentStatusEnum(): PaymentStatus = PaymentStatus.safeParse(paymentStatus)
    fun paymentMethodEnum(): PaymentMethod = PaymentMethod.safeParse(paymentMethod)
    fun overrideTypeEnum(): OverrideType = OverrideType.safeParse(overrideType)
    fun netPaidAmountInr(): Long = when (paymentStatusEnum()) {
        PaymentStatus.VERIFIED -> paidAmountInr.coerceAtLeast(0L)
        PaymentStatus.REFUNDED, PaymentStatus.REVERSED -> (paidAmountInr - refundedAmountInr).coerceAtLeast(0L)
        else -> 0L
    }
}

@Keep
@IgnoreExtraProperties
data class AuditLog(
    @DocumentId val id: String = "",
    val clinicId: String = "",
    val staffUids: List<String> = emptyList(),
    val actorUid: String = "",
    val actorRole: String = "ADMIN",
    val action: String = "",
    val targetId: String = "",
    val details: String = "",
    @ServerTimestamp val createdAt: Timestamp? = null,
)

data class BookingOutcome(
    val appointment: Appointment,
    val reusedExisting: Boolean,
)

enum class SyncState {
    LIVE_SYNCED,
    SYNCING,
    OFFLINE_CACHE,
}

data class SnapshotData<T>(
    val items: T,
    val isFromCache: Boolean,
    val hasPendingWrites: Boolean,
)

@Keep
@IgnoreExtraProperties
data class DoctorProfile(
    @DocumentId val id: String = "",
    val clinicId: String = "",
    val doctorId: String = "",
    val uid: String = "",
    val email: String = "",
    val name: String = "",
    val designation: String = "",
    val specialization: String = "",
    val qualification: String = "",
    val contactNumber: String = "",
    val photoImageData: String = "",
    val description: String = "",
    val active: Boolean = true,
    val workingDays: List<Int> = listOf(1, 2, 3, 4, 5, 6),
    val startTime: String = "09:00",
    val endTime: String = "17:00",
    val currentLocationStatus: String = DoctorLocationStatus.IN_CLINIC.name,
    val consultationStatus: String = ConsultationStatus.NOT_STARTED.name,
    val activeOperatingDate: String = "",
    val currentQueueNumber: Long = 0L,
    val currentAppointmentId: String = "",
    val extendedHoursNote: String = "",
    @get:PropertyName("isRemoved")
    @PropertyName("isRemoved")
    val isRemoved: Boolean = false,
    val removedAt: String = "",
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null,
) {
    fun locationEnum(): DoctorLocationStatus = DoctorLocationStatus.safeParse(currentLocationStatus)
    fun consultationEnum(): ConsultationStatus = ConsultationStatus.safeParse(consultationStatus)
    fun displayCode(): String = doctorId.ifBlank { id }
    fun isAvailableForBooking(): Boolean = active && !isRemoved
    fun doctorNumber(): Int? {
        val raw = doctorId.ifBlank { id }.trim()
        val match = Regex("""^DR0*(\d+)$""", RegexOption.IGNORE_CASE).matchEntire(raw)
        return match?.groupValues?.get(1)?.toIntOrNull()
    }
    fun isOwnerDoctor(): Boolean = (doctorNumber() == 1) || (displayCode().equals("DR001", ignoreCase = true))
    fun displayDoctorNumberLabel(): String {
        val num = doctorNumber()
        return if (num != null) "Doctor No. $num" else displayCode()
    }
}

@Keep
@IgnoreExtraProperties
data class ReceptionistProfile(
    @DocumentId val id: String = "",
    val clinicId: String = "",
    val receptionistId: String = "",
    val uid: String = "",
    val name: String = "",
    val email: String = "",
    val contactNumber: String = "",
    val active: Boolean = true,
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null,
) {
    fun displayCode(): String = receptionistId.ifBlank { id }
}

data class DoctorCollectionBreakdown(
    val doctorId: String,
    val doctorName: String,
    val totalAppointments: Int,
    val completedCount: Int,
    val cancelledCount: Int,
    val verifiedCashInr: Long,
    val verifiedUpiInr: Long,
    val verifiedOtherInr: Long,
    val refundedInr: Long,
    val netCollectedInr: Long,
)

data class DailyCollectionSummary(
    val totalAppointments: Int,
    val onlineCount: Int,
    val walkInCount: Int,
    val completedCount: Int,
    val cancelledCount: Int,
    val verifiedCashCount: Int,
    val verifiedCashInr: Long,
    val verifiedUpiCount: Int,
    val verifiedUpiInr: Long,
    val verifiedOtherCount: Int,
    val verifiedOtherInr: Long,
    val pendingCount: Int,
    val pendingExpectedInr: Long,
    val notReceivedCount: Int,
    val refundedCount: Int,
    val refundedInr: Long,
    val netVerifiedInr: Long,
    val doctorBreakdowns: List<DoctorCollectionBreakdown>,
    val itemizedRecords: List<Appointment>,
)

@Keep
@IgnoreExtraProperties
data class PatientProfileRecord(
    @DocumentId val id: String = "",
    val clinicId: String = "",
    val patientId: String = "",
    val name: String = "",
    val mobileNumber: String = "",
    val village: String = "",
    val registrationDate: String = "",
    val lastVisitDate: String = "",
    val whatsappConsent: Boolean = false,
    val whatsappConsentDate: String = "",
    val recordStatus: String = "ACTIVE",
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null,
)

@Keep
@IgnoreExtraProperties
data class CampaignRecord(
    @DocumentId val id: String = "",
    val clinicId: String = "",
    val campaignType: String = "APPOINTMENT_REMINDER",
    val title: String = "",
    val messageText: String = "",
    val targetVillage: String = "ALL",
    val recipientCount: Int = 0,
    val sentAt: String = "",
    val status: String = "SENT",
    @ServerTimestamp val createdAt: Timestamp? = null,
)

@Keep
@IgnoreExtraProperties
data class VoiceAlertLogRecord(
    @DocumentId val id: String = "",
    val clinicId: String = "",
    val appointmentId: String = "",
    val doctorId: String = "",
    val patientName: String = "",
    val mobileNumber: String = "",
    val queueNumber: Long = 0L,
    val queueLabel: String = "",
    val queuePosition: Int = 1,
    val announcementText: String = "ನಿಮ್ಮ ಸರದಿ ಬಂದಿದೆ, ದಯವಿಟ್ಟು ಸಿದ್ಧರಾಗಿ.",
    val deliveryStatus: String = "SENT", // "SENT", "DELIVERED", "FAILED"
    val audioPlayedLocally: Boolean = false,
    val fcmDispatched: Boolean = true,
    val timestamp: String = "",
    @ServerTimestamp val createdAt: Timestamp? = null,
)


