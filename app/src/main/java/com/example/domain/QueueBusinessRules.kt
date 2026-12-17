package com.example.domain

import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone

data class DateAvailabilityEvaluation(
    val dateKey: String,
    val isSunday: Boolean,
    val status: AvailabilityStatus,
    val returnDate: String,
    val note: String,
    val bookableByPatient: Boolean,
    val requiredWalkInOverride: OverrideType,
)

object QueueBusinessRules {
    val IST_TIME_ZONE: TimeZone = TimeZone.getTimeZone("Asia/Kolkata")
    private val MOBILE_REGEX = Regex("^[6-9][0-9]{9}$")
    private val DATE_KEY_REGEX = Regex("^20[2-9][0-9]-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$")
    private val REF_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    private val secureRandom = SecureRandom()

    fun todayIstDateKey(nowMillis: Long = System.currentTimeMillis()): String {
        val fmt = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply { timeZone = IST_TIME_ZONE }
        return fmt.format(Date(nowMillis))
    }

    fun upcomingIstDateKeys(days: Int = 14, nowMillis: Long = System.currentTimeMillis()): List<String> {
        val cal = Calendar.getInstance(IST_TIME_ZONE).apply { timeInMillis = nowMillis }
        val fmt = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply { timeZone = IST_TIME_ZONE }
        return (0 until days).map { offset ->
            val copy = cal.clone() as Calendar
            copy.add(Calendar.DAY_OF_YEAR, offset)
            fmt.format(copy.time)
        }
    }

    fun expandDateRange(startDateKey: String, endDateKey: String): List<String> {
        if (!isValidDateKey(startDateKey) || !isValidDateKey(endDateKey)) return emptyList()
        if (endDateKey < startDateKey) return emptyList()
        val fmt = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply {
            timeZone = IST_TIME_ZONE
            isLenient = false
        }
        val start = runCatching { fmt.parse(startDateKey) }.getOrNull() ?: return emptyList()
        val end = runCatching { fmt.parse(endDateKey) }.getOrNull() ?: return emptyList()
        val cal = Calendar.getInstance(IST_TIME_ZONE).apply { time = start }
        val result = mutableListOf<String>()
        var guard = 0
        while (!cal.time.after(end) && guard < 60) {
            result.add(fmt.format(cal.time))
            cal.add(Calendar.DAY_OF_YEAR, 1)
            guard++
        }
        return result
    }

    fun isValidDateKey(dateKey: String): Boolean = DATE_KEY_REGEX.matches(dateKey)

    /** Returns Sunday=0 through Saturday=6 using the clinic's IST date key. */
    fun dayOfWeekIst(dateKey: String): Int? {
        if (!isValidDateKey(dateKey)) return null
        val fmt = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply {
            timeZone = IST_TIME_ZONE
            isLenient = false
        }
        val date = runCatching { fmt.parse(dateKey) }.getOrNull() ?: return null
        val cal = Calendar.getInstance(IST_TIME_ZONE).apply { time = date }
        return cal.get(Calendar.DAY_OF_WEEK) - Calendar.SUNDAY
    }

    fun isSundayIst(dateKey: String): Boolean {
        if (!isValidDateKey(dateKey)) return false
        val fmt = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply {
            timeZone = IST_TIME_ZONE
            isLenient = false
        }
        val date = runCatching { fmt.parse(dateKey) }.getOrNull() ?: return false
        val cal = Calendar.getInstance(IST_TIME_ZONE).apply { time = date }
        return cal.get(Calendar.DAY_OF_WEEK) == Calendar.SUNDAY
    }

    fun formatShortDateDisplay(dateKey: String): String {
        val inFmt = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply { timeZone = IST_TIME_ZONE }
        val outFmt = SimpleDateFormat("EEE, dd MMM", Locale.US).apply { timeZone = IST_TIME_ZONE }
        val parsed = runCatching { inFmt.parse(dateKey) }.getOrNull() ?: return dateKey
        return outFmt.format(parsed)
    }

    fun normalizeMobile(raw: String): String {
        val digits = raw.filter { it.isDigit() }
        return when {
            digits.length == 12 && digits.startsWith("91") -> digits.substring(2)
            digits.length == 11 && digits.startsWith("0") -> digits.substring(1)
            else -> digits
        }
    }

    fun isValidIndianMobile(raw: String): Boolean = MOBILE_REGEX.matches(normalizeMobile(raw))

    fun isValidPatientName(raw: String): Boolean {
        val trimmed = raw.trim()
        return trimmed.length in 2..80
    }

    fun isValidVillageOrTown(raw: String): Boolean {
        val trimmed = raw.trim()
        return trimmed.length in 2..80
    }

    fun generateNextDoctorId(existingDoctors: List<DoctorProfile>): String {
        val nonRemovedDoctors = existingDoctors.filter { !it.isRemoved }
        val usedNumbers = nonRemovedDoctors.mapNotNull { doc ->
            doc.doctorNumber()
        }.toSet()
        var candidate = if (1 in usedNumbers || nonRemovedDoctors.any { it.isOwnerDoctor() }) 2 else 1
        while (candidate in usedNumbers) {
            candidate++
        }
        return "DR" + candidate.toString().padStart(3, '0')
    }

    fun sortDoctorsWithDoctor1First(doctors: List<DoctorProfile>): List<DoctorProfile> {
        return doctors.sortedWith(
            compareBy<DoctorProfile>(
                { if (it.isOwnerDoctor() || it.doctorNumber() == 1 || it.displayCode().equals("DR001", ignoreCase = true)) 0 else 1 },
                { it.doctorNumber() ?: Int.MAX_VALUE },
                { it.name.lowercase(Locale.US) }
            )
        )
    }

    fun generateNextReceptionistId(existingReceptionists: List<ReceptionistProfile>): String {
        val maxNum = existingReceptionists.mapNotNull { rec ->
            val raw = rec.receptionistId.ifBlank { rec.id }
            Regex("^REC(\\d+)$", RegexOption.IGNORE_CASE).matchEntire(raw)?.groupValues?.get(1)?.toIntOrNull()
        }.maxOrNull() ?: 0
        return "REC" + (maxNum + 1).toString().padStart(3, '0')
    }

    /**
     * Deterministic idempotency key for online bookings:
     * - Same patient (same mobile + normalized patient name) on same clinic & date
     *   ALWAYS produces the exact same key, preventing duplicates from repeated taps or network retries.
     * - A second family member sharing the same mobile number has a different name,
     *   so they receive a distinct key and their own next queue number.
     */
    fun buildOnlineIdempotencyKey(
        clinicId: String,
        operatingDate: String,
        mobileNumber: String,
        patientName: String,
    ): String {
        val normalizedMobile = normalizeMobile(mobileNumber)
        val normalizedName = patientName.trim().lowercase(Locale.US).replace(Regex("\\s+"), " ")
        val digest = sha256Short("$clinicId|$operatingDate|$normalizedMobile|$normalizedName")
        val compactDate = operatingDate.replace("-", "")
        return "online_${compactDate}_${normalizedMobile}_$digest"
    }

    fun buildWalkInIdempotencyKey(
        clinicId: String,
        operatingDate: String,
        mobileNumber: String,
        patientName: String,
    ): String {
        val normalizedMobile = normalizeMobile(mobileNumber)
        val normalizedName = patientName.trim().lowercase(Locale.US).replace(Regex("\\s+"), " ")
        val digest = sha256Short("walkin|$clinicId|$operatingDate|$normalizedMobile|$normalizedName")
        val compactDate = operatingDate.replace("-", "")
        return "walkin_${compactDate}_${normalizedMobile}_$digest"
    }

    /** Non-guessable booking reference for QR code (contains zero patient PII). */
    fun generateBookingReference(): String {
        val sb = StringBuilder("CQ-")
        repeat(8) {
            sb.append(REF_ALPHABET[secureRandom.nextInt(REF_ALPHABET.length)])
        }
        return sb.toString()
    }

    /** Standard UPI deep-link URI prefilling clinic VPA and configured minimum advance. */
    fun buildUpiPaymentUri(
        upiId: String,
        payeeName: String,
        amountInr: Long,
        clinicName: String,
        operatingDate: String,
    ): String {
        val encodedPa = urlEncode(upiId.trim())
        val encodedPn = urlEncode(payeeName.trim().ifBlank { clinicName.trim() })
        val encodedTn = urlEncode("Clinic Advance $operatingDate")
        return "upi://pay?pa=$encodedPa&pn=$encodedPn&am=$amountInr&cu=INR&tn=$encodedTn"
    }

    /**
     * Authoritative per-doctor, date-specific availability evaluation.
     * Priority:
     * 1) Doctor-specific saved plan in `doctorAvailability` for `dateKey`
     * 2) Clinic-wide saved plan in `availability` for `dateKey` (if non-bookable, or explicitly opens a holiday)
     * 3) Doctor recurring `workingDays` schedule
     * 4) Clinic `sundayClosed` rule
     * 5) Today-ONLY doctor `currentLocationStatus` (never leaks onto future dates)
     * 6) Daily queue capacity check
     */
    fun evaluateDoctorDateAvailability(
        clinic: Clinic,
        doctor: DoctorProfile?,
        dateKey: String,
        doctorPlansByDate: Map<String, DoctorAvailabilityPlan>,
        clinicPlansByDate: Map<String, AvailabilityPlan>,
        todayDateKey: String = todayIstDateKey(),
        currentBookedCountForDate: Int = 0,
    ): DateAvailabilityEvaluation {
        if (doctor == null) {
            return evaluateDateAvailability(
                clinic = clinic,
                dateKey = dateKey,
                savedPlansByDate = clinicPlansByDate,
                todayDateKey = todayDateKey,
                currentBookedCountForDate = currentBookedCountForDate,
            )
        }

        val sunday = isSundayIst(dateKey)
        val capacityReached = currentBookedCountForDate >= clinic.dailyCapacity

        val explicitDoctorPlan = doctorPlansByDate[dateKey]
        if (explicitDoctorPlan != null) {
            val st = explicitDoctorPlan.statusEnum()
            val bookable = doctor.active && st.isBookable() && !capacityReached
            val overrideRequired = when {
                st == AvailabilityStatus.HOSPITAL_CLOSED -> OverrideType.SUNDAY_HOLIDAY
                !st.isBookable() -> OverrideType.OUT_OF_TOWN_EXCEPTION
                capacityReached -> OverrideType.WEEKDAY_CAPACITY
                else -> OverrideType.NONE
            }
            return DateAvailabilityEvaluation(
                dateKey = dateKey,
                isSunday = sunday,
                status = st,
                returnDate = explicitDoctorPlan.returnDate,
                note = explicitDoctorPlan.note,
                bookableByPatient = bookable,
                requiredWalkInOverride = overrideRequired,
            )
        }

        val explicitClinicPlan = clinicPlansByDate[dateKey]
        if (explicitClinicPlan != null && !explicitClinicPlan.statusEnum().isBookable()) {
            val st = explicitClinicPlan.statusEnum()
            return DateAvailabilityEvaluation(
                dateKey = dateKey,
                isSunday = sunday,
                status = st,
                returnDate = explicitClinicPlan.returnDate,
                note = explicitClinicPlan.note,
                bookableByPatient = false,
                requiredWalkInOverride = if (st == AvailabilityStatus.HOSPITAL_CLOSED) {
                    OverrideType.SUNDAY_HOLIDAY
                } else {
                    OverrideType.OUT_OF_TOWN_EXCEPTION
                },
            )
        }

        if (!doctor.active) {
            return DateAvailabilityEvaluation(
                dateKey = dateKey,
                isSunday = sunday,
                status = AvailabilityStatus.UNAVAILABLE,
                returnDate = "",
                note = "Doctor inactive",
                bookableByPatient = false,
                requiredWalkInOverride = OverrideType.OUT_OF_TOWN_EXCEPTION,
            )
        }

        val dow = dayOfWeekIst(dateKey)
        if (doctor.workingDays.isNotEmpty() && dow != null && dow !in doctor.workingDays) {
            return DateAvailabilityEvaluation(
                dateKey = dateKey,
                isSunday = sunday,
                status = if (sunday && clinic.sundayClosed && explicitClinicPlan == null) {
                    AvailabilityStatus.HOSPITAL_CLOSED
                } else {
                    AvailabilityStatus.UNAVAILABLE
                },
                returnDate = "",
                note = "Not scheduled on this day",
                bookableByPatient = false,
                requiredWalkInOverride = if (sunday && clinic.sundayClosed) {
                    OverrideType.SUNDAY_HOLIDAY
                } else {
                    OverrideType.OUT_OF_TOWN_EXCEPTION
                },
            )
        }

        if (sunday && clinic.sundayClosed && explicitClinicPlan == null) {
            return DateAvailabilityEvaluation(
                dateKey = dateKey,
                isSunday = true,
                status = AvailabilityStatus.HOSPITAL_CLOSED,
                returnDate = "",
                note = "",
                bookableByPatient = false,
                requiredWalkInOverride = OverrideType.SUNDAY_HOLIDAY,
            )
        }

        // Only for TODAY does current-day doctor location affect default availability.
        if (dateKey == todayDateKey) {
            val todayLoc = doctor.locationEnum()
            if (todayLoc != DoctorLocationStatus.NOT_UPDATED && !todayLoc.isBookable()) {
                val mappedStatus = when (todayLoc) {
                    DoctorLocationStatus.OUT_OF_TOWN -> AvailabilityStatus.OUT_OF_TOWN
                    DoctorLocationStatus.ON_LEAVE -> AvailabilityStatus.ON_LEAVE
                    DoctorLocationStatus.TEMPORARILY_UNAVAILABLE -> AvailabilityStatus.TEMPORARILY_UNAVAILABLE
                    DoctorLocationStatus.UNAVAILABLE -> AvailabilityStatus.UNAVAILABLE
                    else -> AvailabilityStatus.UNAVAILABLE
                }
                return DateAvailabilityEvaluation(
                    dateKey = dateKey,
                    isSunday = sunday,
                    status = mappedStatus,
                    returnDate = "",
                    note = "",
                    bookableByPatient = false,
                    requiredWalkInOverride = OverrideType.OUT_OF_TOWN_EXCEPTION,
                )
            }
        }

        return DateAvailabilityEvaluation(
            dateKey = dateKey,
            isSunday = sunday,
            status = AvailabilityStatus.IN_CLINIC,
            returnDate = "",
            note = "",
            bookableByPatient = !capacityReached,
            requiredWalkInOverride = if (capacityReached) OverrideType.WEEKDAY_CAPACITY else OverrideType.NONE,
        )
    }

    /**
     * Authoritative clinic-level date-specific availability evaluation (used for legacy/clinic-wide fallback).
     * Never uses today's current-day doctor location to answer a future date query.
     */
    fun evaluateDateAvailability(
        clinic: Clinic,
        dateKey: String,
        savedPlansByDate: Map<String, AvailabilityPlan>,
        todayDateKey: String = todayIstDateKey(),
        currentBookedCountForDate: Int = 0,
    ): DateAvailabilityEvaluation {
        val sunday = isSundayIst(dateKey)
        val explicitPlan = savedPlansByDate[dateKey]

        if (explicitPlan != null) {
            val st = explicitPlan.statusEnum()
            val bookable = st.isBookable() && currentBookedCountForDate < clinic.dailyCapacity
            val overrideRequired = when {
                st == AvailabilityStatus.HOSPITAL_CLOSED -> OverrideType.SUNDAY_HOLIDAY
                !st.isBookable() -> OverrideType.OUT_OF_TOWN_EXCEPTION
                currentBookedCountForDate >= clinic.dailyCapacity -> OverrideType.WEEKDAY_CAPACITY
                else -> OverrideType.NONE
            }
            return DateAvailabilityEvaluation(
                dateKey = dateKey,
                isSunday = sunday,
                status = st,
                returnDate = explicitPlan.returnDate,
                note = explicitPlan.note,
                bookableByPatient = bookable,
                requiredWalkInOverride = overrideRequired,
            )
        }

        if (sunday && clinic.sundayClosed) {
            return DateAvailabilityEvaluation(
                dateKey = dateKey,
                isSunday = true,
                status = AvailabilityStatus.HOSPITAL_CLOSED,
                returnDate = "",
                note = "",
                bookableByPatient = false,
                requiredWalkInOverride = OverrideType.SUNDAY_HOLIDAY,
            )
        }

        if (dateKey == todayDateKey) {
            val todayLoc = clinic.locationEnum()
            if (todayLoc != DoctorLocationStatus.NOT_UPDATED && !todayLoc.isBookable()) {
                val mappedStatus = when (todayLoc) {
                    DoctorLocationStatus.OUT_OF_TOWN -> AvailabilityStatus.OUT_OF_TOWN
                    DoctorLocationStatus.ON_LEAVE -> AvailabilityStatus.ON_LEAVE
                    DoctorLocationStatus.TEMPORARILY_UNAVAILABLE -> AvailabilityStatus.TEMPORARILY_UNAVAILABLE
                    else -> AvailabilityStatus.UNAVAILABLE
                }
                return DateAvailabilityEvaluation(
                    dateKey = dateKey,
                    isSunday = sunday,
                    status = mappedStatus,
                    returnDate = "",
                    note = "",
                    bookableByPatient = false,
                    requiredWalkInOverride = OverrideType.OUT_OF_TOWN_EXCEPTION,
                )
            }
        }

        val capacityReached = currentBookedCountForDate >= clinic.dailyCapacity
        return DateAvailabilityEvaluation(
            dateKey = dateKey,
            isSunday = sunday,
            status = AvailabilityStatus.IN_TOWN,
            returnDate = "",
            note = "",
            bookableByPatient = !capacityReached,
            requiredWalkInOverride = if (capacityReached) OverrideType.WEEKDAY_CAPACITY else OverrideType.NONE,
        )
    }

    /**
     * Doctor active queue strictly excludes COMPLETED and CANCELLED appointments.
     * Completed records remain intact in the historical Daily Register.
     */
    fun filterDoctorActiveQueue(appointments: List<Appointment>): List<Appointment> {
        return appointments
            .filter {
                val status = it.queueStatusEnum()
                status == QueueStatus.IN_CONSULTATION ||
                    status == QueueStatus.WAITING ||
                    status == QueueStatus.ABSENT
            }
            .sortedWith(
                compareBy<Appointment>(
                    {
                        when (it.queueStatusEnum()) {
                            QueueStatus.IN_CONSULTATION -> 0
                            QueueStatus.WAITING -> 1
                            QueueStatus.ABSENT -> 2
                            else -> 3
                        }
                    },
                    { if (it.emergencyPriority) 0 else 1 },
                    { if (it.absentReturnPriority) 0 else 1 },
                    { it.queueNumber },
                )
            )
    }

    fun findNextEligiblePatient(appointments: List<Appointment>): Appointment? {
        return filterDoctorActiveQueue(appointments)
            .firstOrNull { it.queueStatusEnum() == QueueStatus.WAITING }
    }

    fun findNextTwoEligiblePatients(appointments: List<Appointment>): List<Appointment> {
        return filterDoctorActiveQueue(appointments)
            .filter { it.queueStatusEnum() == QueueStatus.WAITING }
            .take(2)
    }

    fun searchAppointments(appointments: List<Appointment>, rawQuery: String): List<Appointment> {
        val q = rawQuery.trim().lowercase(Locale.US)
        if (q.isEmpty()) return appointments.sortedBy { it.queueNumber }
        val normalizedQueueQuery = q.removePrefix("q-").removePrefix("q")
        return appointments.filter { appt ->
            appt.patientName.lowercase(Locale.US).contains(q) ||
                appt.mobileNumber.contains(q) ||
                appt.villageOrTown.lowercase(Locale.US).contains(q) ||
                appt.doctorName.lowercase(Locale.US).contains(q) ||
                appt.bookingRef.lowercase(Locale.US).contains(q) ||
                appt.queueLabel().lowercase(Locale.US).contains(q) ||
                (normalizedQueueQuery.isNotEmpty() && appt.queueNumber.toString() == normalizedQueueQuery)
        }.sortedBy { it.queueNumber }
    }

    fun computeDailyCollectionSummary(
        appointments: List<Appointment>,
        doctors: List<DoctorProfile>,
    ): DailyCollectionSummary {
        val sorted = appointments.sortedBy { it.queueNumber }
        val onlineCount = sorted.count { it.sourceEnum() == BookingSource.ONLINE }
        val walkInCount = sorted.count { it.sourceEnum() == BookingSource.WALK_IN }
        val completedCount = sorted.count { it.queueStatusEnum() == QueueStatus.COMPLETED }
        val cancelledCount = sorted.count { it.queueStatusEnum() == QueueStatus.CANCELLED }

        var verifiedCashCount = 0
        var verifiedCashInr = 0L
        var verifiedUpiCount = 0
        var verifiedUpiInr = 0L
        var verifiedOtherCount = 0
        var verifiedOtherInr = 0L
        var pendingCount = 0
        var pendingExpectedInr = 0L
        var notReceivedCount = 0
        var refundedCount = 0
        var refundedInr = 0L

        sorted.forEach { appt ->
            val pStatus = appt.paymentStatusEnum()
            val method = appt.paymentMethodEnum()
            when (pStatus) {
                PaymentStatus.VERIFIED -> {
                    when (method) {
                        PaymentMethod.CASH -> {
                            verifiedCashCount++
                            verifiedCashInr += appt.paidAmountInr.coerceAtLeast(0L)
                        }
                        PaymentMethod.UPI -> {
                            verifiedUpiCount++
                            verifiedUpiInr += appt.paidAmountInr.coerceAtLeast(0L)
                        }
                        PaymentMethod.NONE -> {
                            verifiedOtherCount++
                            verifiedOtherInr += appt.paidAmountInr.coerceAtLeast(0L)
                        }
                    }
                }
                PaymentStatus.REFUNDED, PaymentStatus.REVERSED -> {
                    refundedCount++
                    val effectiveRefund = if (appt.refundedAmountInr > 0L) appt.refundedAmountInr else appt.paidAmountInr
                    refundedInr += effectiveRefund.coerceAtLeast(0L)
                }
                PaymentStatus.PENDING, PaymentStatus.INITIATED -> {
                    pendingCount++
                    if (appt.queueStatusEnum() != QueueStatus.CANCELLED) {
                        pendingExpectedInr += appt.advanceAmountInr.coerceAtLeast(0L)
                    }
                }
                PaymentStatus.NOT_RECEIVED -> {
                    notReceivedCount++
                }
            }
        }

        val netVerifiedInr = (verifiedCashInr + verifiedUpiInr + verifiedOtherInr).coerceAtLeast(0L)
        val doctorNamesById = doctors.associate { it.id to it.name }
        val breakdowns = sorted
            .groupBy { it.doctorId.ifBlank { "unassigned-historical" } }
            .entries
            .map { (docId, list) ->
                val resolvedName = when {
                    docId == "unassigned-historical" -> "Historical / Unassigned"
                    else -> doctorNamesById[docId]
                        ?: list.firstNotNullOfOrNull { it.doctorName.takeIf { n -> n.isNotBlank() } }
                        ?: docId
                }
                var cash = 0L
                var upi = 0L
                var other = 0L
                var ref = 0L
                list.forEach { appt ->
                    when (appt.paymentStatusEnum()) {
                        PaymentStatus.VERIFIED -> when (appt.paymentMethodEnum()) {
                            PaymentMethod.CASH -> cash += appt.paidAmountInr.coerceAtLeast(0L)
                            PaymentMethod.UPI -> upi += appt.paidAmountInr.coerceAtLeast(0L)
                            PaymentMethod.NONE -> other += appt.paidAmountInr.coerceAtLeast(0L)
                        }
                        PaymentStatus.REFUNDED, PaymentStatus.REVERSED -> {
                            ref += (if (appt.refundedAmountInr > 0L) appt.refundedAmountInr else appt.paidAmountInr).coerceAtLeast(0L)
                        }
                        else -> Unit
                    }
                }
                DoctorCollectionBreakdown(
                    doctorId = docId,
                    doctorName = resolvedName,
                    totalAppointments = list.size,
                    completedCount = list.count { it.queueStatusEnum() == QueueStatus.COMPLETED },
                    cancelledCount = list.count { it.queueStatusEnum() == QueueStatus.CANCELLED },
                    verifiedCashInr = cash,
                    verifiedUpiInr = upi,
                    verifiedOtherInr = other,
                    refundedInr = ref,
                    netCollectedInr = (cash + upi + other).coerceAtLeast(0L),
                )
            }
            .sortedBy { it.doctorName.lowercase(Locale.US) }

        return DailyCollectionSummary(
            totalAppointments = sorted.size,
            onlineCount = onlineCount,
            walkInCount = walkInCount,
            completedCount = completedCount,
            cancelledCount = cancelledCount,
            verifiedCashCount = verifiedCashCount,
            verifiedCashInr = verifiedCashInr,
            verifiedUpiCount = verifiedUpiCount,
            verifiedUpiInr = verifiedUpiInr,
            verifiedOtherCount = verifiedOtherCount,
            verifiedOtherInr = verifiedOtherInr,
            pendingCount = pendingCount,
            pendingExpectedInr = pendingExpectedInr,
            notReceivedCount = notReceivedCount,
            refundedCount = refundedCount,
            refundedInr = refundedInr,
            netVerifiedInr = netVerifiedInr,
            doctorBreakdowns = breakdowns,
            itemizedRecords = sorted,
        )
    }

    private fun sha256Short(input: String): String {
        val bytes = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(StandardCharsets.UTF_8))
        return bytes.take(6).joinToString("") { "%02x".format(it) }
    }

    private fun urlEncode(value: String): String =
        URLEncoder.encode(value, StandardCharsets.UTF_8.name()).replace("+", "%20")
}
