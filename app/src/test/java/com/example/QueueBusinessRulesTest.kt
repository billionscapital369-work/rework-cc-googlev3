package com.example

import com.example.domain.AppLanguage
import com.example.domain.Appointment
import com.example.domain.AvailabilityPlan
import com.example.domain.AvailabilityStatus
import com.example.domain.BookingSource
import com.example.domain.Clinic
import com.example.domain.DoctorAvailabilityPlan
import com.example.domain.DoctorLocationStatus
import com.example.domain.DoctorProfile
import com.example.domain.OverrideType
import com.example.domain.PaymentMethod
import com.example.domain.PaymentStatus
import com.example.domain.QueueBusinessRules
import com.example.domain.QueueStatus
import com.example.domain.ReceptionistProfile
import com.example.localization.AppStrings
import com.example.util.QrCodeGenerator
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class QueueBusinessRulesTest {

    private fun sampleClinic() = Clinic(
        id = "clinic_1",
        ownerUid = "doc_1",
        staffUids = listOf("doc_1", "rec_1"),
        doctorUids = listOf("doc_1"),
        receptionistUids = listOf("rec_1"),
        clinicName = "Shree Sai Clinic",
        townOrCity = "Dharwad",
        doctorName = "Dr. Mahesh Kulkarni",
        doctorSpecialization = "General Physician",
        upiId = "shreesai@upi",
        upiPayeeName = "Shree Sai Clinic",
        minAdvanceInr = 150L,
        dailyCapacity = 30L,
        sundayClosed = true,
        doctorLocationStatus = DoctorLocationStatus.IN_TOWN.name,
    )

    @Test
    fun mobileValidation_acceptsValidIndianNumbers_andRejectsInvalid() {
        assertTrue(QueueBusinessRules.isValidIndianMobile("9876543210"))
        assertTrue(QueueBusinessRules.isValidIndianMobile("+91 9876543210"))
        assertTrue(QueueBusinessRules.isValidIndianMobile("09876543210"))
        assertFalse(QueueBusinessRules.isValidIndianMobile("1234567890"))
        assertFalse(QueueBusinessRules.isValidIndianMobile("98765"))
        assertFalse(QueueBusinessRules.isValidIndianMobile("abcdefghij"))
    }

    @Test
    fun idempotencyKey_preventsDuplicateForRepeatedTaps_allowsFamilyMemberWithSharedMobile() {
        val tap1 = QueueBusinessRules.buildOnlineIdempotencyKey("c1", "2026-12-14", "9876543210", "Ramesh Patil")
        val tap2 = QueueBusinessRules.buildOnlineIdempotencyKey("c1", "2026-12-14", "9876543210", "  ramesh   patil ")
        val familyMember = QueueBusinessRules.buildOnlineIdempotencyKey("c1", "2026-12-14", "9876543210", "Lakshmi Patil")

        assertEquals("Repeated confirmation taps must produce identical idempotency key", tap1, tap2)
        assertNotEquals("Different family member sharing mobile must get distinct key", tap1, familyMember)
    }

    @Test
    fun upiPaymentUri_containsConfiguredVpaAndExactMinimumAdvance() {
        val uri = QueueBusinessRules.buildUpiPaymentUri(
            upiId = "shreesai@upi",
            payeeName = "Shree Sai Clinic",
            amountInr = 150L,
            clinicName = "Shree Sai Clinic",
            operatingDate = "2026-12-14",
        )
        assertTrue(uri.startsWith("upi://pay?"))
        assertTrue(uri.contains("pa=shreesai%40upi"))
        assertTrue(uri.contains("am=150"))
        assertTrue(uri.contains("cu=INR"))
    }

    @Test
    fun qrCodeGenerator_producesValidSquareMatrixWithFinderPatterns() {
        val ref = QueueBusinessRules.generateBookingReference()
        assertTrue(ref.startsWith("CQ-"))
        assertEquals(11, ref.length)

        val qr = QrCodeGenerator.encode(ref)
        assertTrue(qr.size >= 21)
        assertEquals(qr.size * qr.size, qr.modules.size)
        // Top-left finder pattern center (3, 3) is always dark
        assertTrue(qr.isDark(3, 3))
    }

    @Test
    fun futureAvailability_usesDateSpecificPlan_notTodayLocation_andReflectsReset() {
        val clinic = sampleClinic().copy(doctorLocationStatus = DoctorLocationStatus.OUT_OF_TOWN.name)
        val futureMonday = "2026-12-14"
        val futureTuesday = "2026-12-15"

        // Without a plan for futureMonday, today's OUT_OF_TOWN must NOT block futureMonday
        val openEval = QueueBusinessRules.evaluateDateAvailability(
            clinic = clinic,
            dateKey = futureMonday,
            savedPlansByDate = emptyMap(),
            todayDateKey = "2026-12-11",
        )
        assertTrue(openEval.bookableByPatient)
        assertEquals(AvailabilityStatus.IN_TOWN, openEval.status)

        // When doctor saves OUT_OF_TOWN plan with return date for futureTuesday
        val savedPlans = mapOf(
            futureTuesday to AvailabilityPlan(
                id = futureTuesday,
                clinicId = clinic.id,
                dateKey = futureTuesday,
                status = AvailabilityStatus.OUT_OF_TOWN.name,
                returnDate = "2026-12-18",
            )
        )
        val blockedEval = QueueBusinessRules.evaluateDateAvailability(
            clinic = clinic,
            dateKey = futureTuesday,
            savedPlansByDate = savedPlans,
            todayDateKey = "2026-12-11",
        )
        assertFalse(blockedEval.bookableByPatient)
        assertEquals("2026-12-18", blockedEval.returnDate)
        assertEquals(OverrideType.OUT_OF_TOWN_EXCEPTION, blockedEval.requiredWalkInOverride)

        // After Reset Availability Plan (plan deleted from server)
        val afterResetEval = QueueBusinessRules.evaluateDateAvailability(
            clinic = clinic,
            dateKey = futureTuesday,
            savedPlansByDate = emptyMap(),
            todayDateKey = "2026-12-11",
        )
        assertTrue(afterResetEval.bookableByPatient)
        assertEquals(OverrideType.NONE, afterResetEval.requiredWalkInOverride)
    }

    @Test
    fun dayOfWeekIst_usesSundayZeroBasedWeekdaysAndRejectsInvalidDates() {
        assertEquals(1, QueueBusinessRules.dayOfWeekIst("2026-12-14")) // Monday
        assertEquals(0, QueueBusinessRules.dayOfWeekIst("2026-12-13")) // Sunday
        assertEquals(6, QueueBusinessRules.dayOfWeekIst("2026-12-19")) // Saturday
        assertEquals(null, QueueBusinessRules.dayOfWeekIst("2026-02-30"))
    }

    @Test
    fun dayOfWeekIst_isIndependentOfDeviceDefaultTimeZone() {
        val originalTimeZone = java.util.TimeZone.getDefault()
        try {
            val expected = QueueBusinessRules.dayOfWeekIst("2026-12-14")
            java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("Pacific/Honolulu"))
            assertEquals(expected, QueueBusinessRules.dayOfWeekIst("2026-12-14"))
            assertEquals(1, QueueBusinessRules.dayOfWeekIst("2026-12-14"))
        } finally {
            java.util.TimeZone.setDefault(originalTimeZone)
        }
    }

    @Test
    fun sundayClosedAndCapacityRules_requireExplicitOverrides() {
        val clinic = sampleClinic()
        // 2026-12-13 is a Sunday
        val sundayEval = QueueBusinessRules.evaluateDateAvailability(
            clinic = clinic,
            dateKey = "2026-12-13",
            savedPlansByDate = emptyMap(),
            todayDateKey = "2026-12-11",
        )
        assertTrue(sundayEval.isSunday)
        assertFalse(sundayEval.bookableByPatient)
        assertEquals(OverrideType.SUNDAY_HOLIDAY, sundayEval.requiredWalkInOverride)

        // Weekday at capacity requires WEEKDAY_CAPACITY override
        val capEval = QueueBusinessRules.evaluateDateAvailability(
            clinic = clinic,
            dateKey = "2026-12-14",
            savedPlansByDate = emptyMap(),
            todayDateKey = "2026-12-11",
            currentBookedCountForDate = 30,
        )
        assertFalse(capEval.bookableByPatient)
        assertEquals(OverrideType.WEEKDAY_CAPACITY, capEval.requiredWalkInOverride)
    }

    @Test
    fun doctorActiveQueue_excludesCompletedAndCancelled_andPrioritizesEmergencyAndReturned() {
        val list = listOf(
            Appointment(id = "a1", queueNumber = 1, queueStatus = QueueStatus.COMPLETED.name, patientName = "Done Patient"),
            Appointment(id = "a2", queueNumber = 2, queueStatus = QueueStatus.WAITING.name, patientName = "Normal Q2"),
            Appointment(id = "a3", queueNumber = 3, queueStatus = QueueStatus.IN_CONSULTATION.name, patientName = "In Chamber Q3"),
            Appointment(id = "a4", queueNumber = 4, queueStatus = QueueStatus.WAITING.name, emergencyPriority = true, patientName = "Emergency Q4"),
            Appointment(id = "a5", queueNumber = 5, queueStatus = QueueStatus.ABSENT.name, patientName = "Absent Q5"),
            Appointment(id = "a6", queueNumber = 6, queueStatus = QueueStatus.CANCELLED.name, patientName = "Cancelled Q6"),
        )
        val active = QueueBusinessRules.filterDoctorActiveQueue(list)
        assertEquals(4, active.size)
        assertFalse(active.any { it.queueStatusEnum() == QueueStatus.COMPLETED })
        assertFalse(active.any { it.queueStatusEnum() == QueueStatus.CANCELLED })
        assertEquals("a3", active[0].id) // IN_CONSULTATION first
        assertEquals("a4", active[1].id) // Emergency WAITING next
        assertEquals("a2", active[2].id) // Normal WAITING
        assertEquals("a5", active[3].id) // ABSENT last
    }

    @Test
    fun nextEligiblePatient_keepsEmergencyAndReturnedWaitingAheadOfNormalAndAbsent() {
        val appointments = listOf(
            Appointment(
                id = "normal",
                queueNumber = 1,
                queueStatus = QueueStatus.WAITING.name,
                patientName = "Normal Patient",
            ),
            Appointment(
                id = "returned",
                queueNumber = 8,
                queueStatus = QueueStatus.WAITING.name,
                absentReturnPriority = true,
                patientName = "Returned Patient",
            ),
            Appointment(
                id = "emergency",
                queueNumber = 12,
                queueStatus = QueueStatus.WAITING.name,
                emergencyPriority = true,
                patientName = "Emergency Patient",
            ),
            Appointment(
                id = "absent",
                queueNumber = 2,
                queueStatus = QueueStatus.ABSENT.name,
                emergencyPriority = true,
                patientName = "Absent Patient",
            ),
            Appointment(
                id = "in_chamber",
                queueNumber = 3,
                queueStatus = QueueStatus.IN_CONSULTATION.name,
                patientName = "Current Patient",
            ),
        )

        val active = QueueBusinessRules.filterDoctorActiveQueue(appointments)

        assertEquals(
            listOf("in_chamber", "emergency", "returned", "normal", "absent"),
            active.map { it.id },
        )
        assertEquals("emergency", QueueBusinessRules.findNextEligiblePatient(appointments)?.id)
    }

    @Test
    fun nextEligiblePatient_returnsNullWhenNoWaitingPatientExists() {
        val appointments = listOf(
            Appointment(id = "absent", queueNumber = 1, queueStatus = QueueStatus.ABSENT.name),
            Appointment(id = "done", queueNumber = 2, queueStatus = QueueStatus.COMPLETED.name),
            Appointment(id = "cancelled", queueNumber = 3, queueStatus = QueueStatus.CANCELLED.name),
        )

        assertEquals(null, QueueBusinessRules.findNextEligiblePatient(appointments))
    }

    @Test
    fun receptionistSearch_findsByNameMobileQueueNumberOrBookingRef() {
        val appts = listOf(
            Appointment(id = "1", queueNumber = 5, bookingRef = "CQ-AB12CD34", patientName = "Savitri Devi", mobileNumber = "9845012345"),
            Appointment(id = "2", queueNumber = 6, bookingRef = "CQ-XY98ZW76", patientName = "Basavaraj", mobileNumber = "9900112233"),
        )
        assertEquals("1", QueueBusinessRules.searchAppointments(appts, "Q-5").single().id)
        assertEquals("1", QueueBusinessRules.searchAppointments(appts, "5").single().id)
        assertEquals("1", QueueBusinessRules.searchAppointments(appts, "CQ-AB12").single().id)
        assertEquals("2", QueueBusinessRules.searchAppointments(appts, "9900112233").single().id)
        assertEquals("2", QueueBusinessRules.searchAppointments(appts, "basav").single().id)
        val withDetails = appts.mapIndexed { index, appt ->
            appt.copy(
                doctorName = if (index == 0) "Dr. Meera" else "Dr. Ravi",
                villageOrTown = if (index == 0) "Vijayapura" else "Bagalkot",
            )
        }
        assertEquals("1", QueueBusinessRules.searchAppointments(withDetails, "vijayapura").single().id)
        assertEquals("2", QueueBusinessRules.searchAppointments(withDetails, "dr. ravi").single().id)
    }

    @Test
    fun trilingualLocalization_allLanguagesRenderChamberQueueNumber() {
        AppLanguage.entries.forEach { lang ->
            val str = AppStrings.forLanguage(lang)
            assertTrue(str.consultationInProgressWithChamber(5).contains("Q-5"))
            assertTrue(str.doctorExpectedBackOn("2026-12-20").contains("2026-12-20"))
            assertTrue(str.step9NewFamilyBooking.isNotBlank())
        }
    }

    @Test
    fun doctorAvailability_isolatesDoctorsAndProtectsFutureDatesFromTodayLocation() {
        val clinic = sampleClinic()
        val drA = DoctorProfile(
            id = "doc_a",
            doctorId = "DR001",
            name = "Dr. A",
            active = true,
            workingDays = listOf(1, 2, 3, 4, 5, 6),
            currentLocationStatus = DoctorLocationStatus.OUT_OF_TOWN.name,
        )
        val drB = DoctorProfile(
            id = "doc_b",
            doctorId = "DR002",
            name = "Dr. B",
            active = true,
            workingDays = listOf(1, 2, 4, 5, 6), // Off on Wednesdays (3)
            currentLocationStatus = DoctorLocationStatus.IN_CLINIC.name,
        )

        val today = "2026-12-14" // Monday
        val dec15 = "2026-12-15" // Tuesday
        val dec16 = "2026-12-16" // Wednesday

        // Today: Dr A is OUT_OF_TOWN, Dr B is IN_CLINIC (doctors isolated)
        val drAToday = QueueBusinessRules.evaluateDoctorDateAvailability(
            clinic = clinic,
            doctor = drA,
            dateKey = today,
            doctorPlansByDate = emptyMap(),
            clinicPlansByDate = emptyMap(),
            todayDateKey = today,
        )
        val drBToday = QueueBusinessRules.evaluateDoctorDateAvailability(
            clinic = clinic,
            doctor = drB,
            dateKey = today,
            doctorPlansByDate = emptyMap(),
            clinicPlansByDate = emptyMap(),
            todayDateKey = today,
        )
        assertFalse(drAToday.bookableByPatient)
        assertEquals(AvailabilityStatus.OUT_OF_TOWN, drAToday.status)
        assertTrue(drBToday.bookableByPatient)
        assertEquals(AvailabilityStatus.IN_CLINIC, drBToday.status)

        // Future date (Tuesday): Today's OUT_OF_TOWN does NOT block Dr A's future dates
        val drAFutureOpen = QueueBusinessRules.evaluateDoctorDateAvailability(
            clinic = clinic,
            doctor = drA,
            dateKey = dec15,
            doctorPlansByDate = emptyMap(),
            clinicPlansByDate = emptyMap(),
            todayDateKey = today,
        )
        assertTrue(drAFutureOpen.bookableByPatient)

        // Doctor-specific future plan blocks Dec 15 ONLY while Dec 16 remains open
        val plansA = mapOf(
            dec15 to DoctorAvailabilityPlan(
                id = "doc_a__$dec15",
                clinicId = clinic.id,
                doctorId = drA.id,
                dateKey = dec15,
                status = AvailabilityStatus.ON_LEAVE.name,
                returnDate = dec16,
            )
        )
        val drADec15 = QueueBusinessRules.evaluateDoctorDateAvailability(
            clinic = clinic,
            doctor = drA,
            dateKey = dec15,
            doctorPlansByDate = plansA,
            clinicPlansByDate = emptyMap(),
            todayDateKey = today,
        )
        val drADec16 = QueueBusinessRules.evaluateDoctorDateAvailability(
            clinic = clinic,
            doctor = drA,
            dateKey = dec16,
            doctorPlansByDate = plansA,
            clinicPlansByDate = emptyMap(),
            todayDateKey = today,
        )
        assertFalse(drADec15.bookableByPatient)
        assertEquals(AvailabilityStatus.ON_LEAVE, drADec15.status)
        assertEquals(dec16, drADec15.returnDate)
        assertTrue(drADec16.bookableByPatient)

        // Dr B is not scheduled on Wednesday (dec16)
        val drBDec16 = QueueBusinessRules.evaluateDoctorDateAvailability(
            clinic = clinic,
            doctor = drB,
            dateKey = dec16,
            doctorPlansByDate = emptyMap(),
            clinicPlansByDate = emptyMap(),
            todayDateKey = today,
        )
        assertFalse(drBDec16.bookableByPatient)
        assertEquals(AvailabilityStatus.UNAVAILABLE, drBDec16.status)
    }

    @Test
    fun dailyCollectionSummary_computesCashUpiPendingRefundedAndDoctorBreakdowns() {
        val doctors = listOf(
            DoctorProfile(id = "doc_1", doctorId = "DR001", name = "Dr. Meera"),
            DoctorProfile(id = "doc_2", doctorId = "DR002", name = "Dr. Ravi"),
        )
        val appointments = listOf(
            Appointment(
                id = "1",
                doctorId = "doc_1",
                doctorName = "Dr. Meera",
                queueNumber = 1,
                bookingSource = BookingSource.ONLINE.name,
                queueStatus = QueueStatus.COMPLETED.name,
                paymentStatus = PaymentStatus.VERIFIED.name,
                paymentMethod = PaymentMethod.UPI.name,
                advanceAmountInr = 100L,
                paidAmountInr = 250L,
            ),
            Appointment(
                id = "2",
                doctorId = "doc_2",
                doctorName = "Dr. Ravi",
                queueNumber = 1,
                bookingSource = BookingSource.WALK_IN.name,
                queueStatus = QueueStatus.COMPLETED.name,
                paymentStatus = PaymentStatus.VERIFIED.name,
                paymentMethod = PaymentMethod.CASH.name,
                advanceAmountInr = 100L,
                paidAmountInr = 300L,
            ),
            Appointment(
                id = "3",
                doctorId = "doc_1",
                doctorName = "Dr. Meera",
                queueNumber = 2,
                bookingSource = BookingSource.ONLINE.name,
                queueStatus = QueueStatus.WAITING.name,
                paymentStatus = PaymentStatus.INITIATED.name,
                paymentMethod = PaymentMethod.UPI.name,
                advanceAmountInr = 150L,
                paidAmountInr = 0L,
            ),
            Appointment(
                id = "4",
                doctorId = "",
                queueNumber = 9,
                bookingSource = BookingSource.WALK_IN.name,
                queueStatus = QueueStatus.CANCELLED.name,
                paymentStatus = PaymentStatus.REFUNDED.name,
                paymentMethod = PaymentMethod.CASH.name,
                advanceAmountInr = 100L,
                paidAmountInr = 100L,
                refundedAmountInr = 100L,
            ),
        )
        val summary = QueueBusinessRules.computeDailyCollectionSummary(appointments, doctors)
        assertEquals(4, summary.totalAppointments)
        assertEquals(2, summary.onlineCount)
        assertEquals(2, summary.walkInCount)
        assertEquals(2, summary.completedCount)
        assertEquals(1, summary.cancelledCount)
        assertEquals(300L, summary.verifiedCashInr)
        assertEquals(250L, summary.verifiedUpiInr)
        assertEquals(550L, summary.netVerifiedInr)
        assertEquals(1, summary.pendingCount)
        assertEquals(150L, summary.pendingExpectedInr)
        assertEquals(1, summary.refundedCount)
        assertEquals(100L, summary.refundedInr)

        val dr1 = summary.doctorBreakdowns.first { it.doctorId == "doc_1" }
        assertEquals(250L, dr1.netCollectedInr)
        val historical = summary.doctorBreakdowns.first { it.doctorId == "unassigned-historical" }
        assertEquals("Historical / Unassigned", historical.doctorName)
        assertEquals(100L, historical.refundedInr)
    }

    @Test
    fun idGenerators_createSequentialAndReusableDoctorAndPermanentReceptionistCodes() {
        val docsWithGap = listOf(
            DoctorProfile(id = "legacy-primary", doctorId = "legacy-primary"),
            DoctorProfile(id = "doc_abc", doctorId = "DR001"),
            DoctorProfile(id = "doc_xyz", doctorId = "DR004"),
        )
        assertEquals("DR002", QueueBusinessRules.generateNextDoctorId(docsWithGap))

        val contiguousDocs = listOf(
            DoctorProfile(id = "DR001", doctorId = "DR001"),
            DoctorProfile(id = "DR002", doctorId = "DR002"),
            DoctorProfile(id = "DR003", doctorId = "DR003"),
        )
        assertEquals("DR004", QueueBusinessRules.generateNextDoctorId(contiguousDocs))

        val recs = listOf(
            ReceptionistProfile(id = "r1", receptionistId = "REC001"),
            ReceptionistProfile(id = "r2", receptionistId = "REC002"),
        )
        assertEquals("REC003", QueueBusinessRules.generateNextReceptionistId(recs))
    }

    @Test
    fun doctorNumberReuse_reusesRemovedNumbersWhilePreservingDeactivatedAndOwnerNumbers() {
        val owner = DoctorProfile(id = "DR001", doctorId = "DR001", name = "Owner Doc", active = true, isRemoved = false)
        val dr2Removed = DoctorProfile(id = "DR002", doctorId = "DR002", name = "Left Doc", active = false, isRemoved = true)
        val dr3Deactivated = DoctorProfile(id = "DR003", doctorId = "DR003", name = "Paused Doc", active = false, isRemoved = false)

        // DR002 was removed -> next allocated ID should recycle DR002, NOT skip to DR004 and NOT take DR003
        assertEquals("DR002", QueueBusinessRules.generateNextDoctorId(listOf(owner, dr2Removed, dr3Deactivated)))

        // Doctor No. 1 is permanently protected and always sorted first
        val sorted = QueueBusinessRules.sortDoctorsWithDoctor1First(listOf(dr3Deactivated, owner))
        assertEquals(listOf("DR001", "DR003"), sorted.map { it.id })
        assertTrue(owner.isOwnerDoctor())
        assertFalse(dr3Deactivated.isOwnerDoctor())
    }

    @Test
    fun findNextTwoEligiblePatients_selectsTopTwoWaitingByQueuePriority() {
        val queue = listOf(
            Appointment(id = "in_chamber", queueNumber = 1, queueStatus = QueueStatus.IN_CONSULTATION.name, patientName = "Current"),
            Appointment(id = "wait_2", queueNumber = 2, queueStatus = QueueStatus.WAITING.name, patientName = "Wait 2"),
            Appointment(id = "absent_3", queueNumber = 3, queueStatus = QueueStatus.ABSENT.name, patientName = "Absent"),
            Appointment(id = "wait_4", queueNumber = 4, queueStatus = QueueStatus.WAITING.name, patientName = "Wait 4"),
            Appointment(id = "emerg_5", queueNumber = 5, queueStatus = QueueStatus.WAITING.name, emergencyPriority = true, patientName = "Emergency 5"),
        )

        val nextTwo = QueueBusinessRules.findNextTwoEligiblePatients(queue)
        assertEquals(listOf("emerg_5", "wait_2"), nextTwo.map { it.id })
    }
}

