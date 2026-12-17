package com.example.ui.receptionist

import android.content.Context
import android.content.Intent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.FactCheck
import androidx.compose.material.icons.filled.SwapHoriz
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.example.domain.Appointment
import com.example.domain.AvailabilityPlan
import com.example.domain.BookingSource
import com.example.domain.Clinic
import com.example.domain.DoctorAvailabilityPlan
import com.example.domain.DoctorProfile
import com.example.domain.MobileOwnership
import com.example.domain.OverrideType
import com.example.domain.PaymentMethod
import com.example.domain.PaymentStatus
import com.example.domain.QueueBusinessRules
import com.example.domain.QueueStatus
import com.example.localization.LocalizedStrings
import com.example.ui.components.PaymentStatusChip
import com.example.ui.components.QueueStatusChip
import com.example.ui.components.QueueTokenPill
import com.example.ui.theme.StatusInTownDarkGreen
import com.example.ui.theme.StatusUnavailableContainer
import com.example.ui.theme.StatusUnavailableRed
import com.example.ui.theme.StatusWarningAmber
import com.example.ui.theme.StatusWarningContainer
import com.example.ui.theme.TokenMonoFontFamily

@Composable
internal fun ReceptionMetric(label: String, value: String, modifier: Modifier = Modifier) {
    Surface(
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.35f)),
        modifier = modifier,
    ) {
        Column(
            modifier = Modifier.padding(vertical = 10.dp, horizontal = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                text = value,
                style = MaterialTheme.typography.titleMedium.copy(fontFamily = TokenMonoFontFamily),
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.primary,
            )
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                softWrap = true,
            )
        }
    }
}

@Composable
internal fun ReceptionAppointmentCard(
    appointment: Appointment,
    doctorLabel: String,
    isBusy: Boolean,
    strings: LocalizedStrings,
    onVerify: () -> Unit,
    onReassign: (() -> Unit)?,
    onMarkAbsent: () -> Unit,
    onMarkReturned: () -> Unit,
) {
    val status = appointment.queueStatusEnum()
    Card(
        modifier = Modifier.fillMaxWidth().testTag("reception_appt_card_${appointment.id}"),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp),
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    QueueTokenPill(queueLabel = appointment.queueLabel(), isActive = status == QueueStatus.IN_CONSULTATION)
                    val isWalkIn = appointment.sourceEnum() == BookingSource.WALK_IN
                    Surface(
                        color = if (isWalkIn) MaterialTheme.colorScheme.tertiaryContainer else MaterialTheme.colorScheme.secondaryContainer,
                        shape = RoundedCornerShape(8.dp),
                    ) {
                        Text(
                            text = if (isWalkIn) "WALK-IN" else "ONLINE",
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        )
                    }
                    if (appointment.arrived) {
                        Text("Arrived", style = MaterialTheme.typography.labelSmall, color = StatusInTownDarkGreen, fontWeight = FontWeight.Bold)
                    }
                }
                QueueStatusChip(status = status, strings = strings)
            }

            Text(appointment.patientName, style = MaterialTheme.typography.titleMedium)
            Text("Doctor: $doctorLabel", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            Text(
                text = "${appointment.mobileNumber} • ${appointment.villageOrTown} • ${appointment.bookingRef}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                PaymentStatusChip(status = appointment.paymentStatusEnum(), strings = strings)
                Text(
                    text = "Paid ₹${appointment.paidAmountInr} / Adv ₹${appointment.advanceAmountInr}",
                    style = MaterialTheme.typography.labelMedium.copy(fontFamily = TokenMonoFontFamily),
                )
            }

            if (appointment.overrideUsed) {
                Surface(color = StatusWarningContainer, shape = RoundedCornerShape(8.dp), modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = "Override [${appointment.overrideType}]: ${appointment.overrideReason}",
                        style = MaterialTheme.typography.bodySmall,
                        color = StatusWarningAmber,
                        modifier = Modifier.padding(8.dp),
                    )
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (status != QueueStatus.CANCELLED) {
                    Button(
                        onClick = onVerify,
                        enabled = !isBusy,
                        modifier = Modifier.testTag("verify_booking_button_${appointment.id}"),
                    ) {
                        Icon(Icons.Filled.FactCheck, contentDescription = null)
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(strings.verifyArrivalAndPayment)
                    }
                }
                if (onReassign != null) {
                    OutlinedButton(onClick = onReassign, enabled = !isBusy) {
                        Icon(Icons.Filled.SwapHoriz, contentDescription = null)
                        Spacer(modifier = Modifier.width(4.dp))
                        Text("Reassign")
                    }
                }
                if (status == QueueStatus.WAITING) {
                    OutlinedButton(onClick = onMarkAbsent, enabled = !isBusy) { Text(strings.markAbsent) }
                } else if (status == QueueStatus.ABSENT) {
                    OutlinedButton(onClick = onMarkReturned, enabled = !isBusy) { Text(strings.markReturned) }
                }
            }
        }
    }
}

@Composable
internal fun ReassignAppointmentDialog(
    appointment: Appointment,
    doctors: List<DoctorProfile>,
    isBusy: Boolean,
    onDismiss: () -> Unit,
    onConfirm: (String, String, String) -> Unit,
) {
    var targetDoctorId by remember {
        mutableStateOf(
            doctors.firstOrNull { it.id != appointment.doctorId }?.id ?: doctors.firstOrNull()?.id.orEmpty()
        )
    }
    var targetDate by remember { mutableStateOf(appointment.operatingDate) }
    var reason by remember { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Reassign ${appointment.queueLabel()}") },
        text = {
            Column(modifier = Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Current doctor: ${appointment.doctorName.ifBlank { "Unassigned" }}")
                Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    doctors.forEach { doc ->
                        FilterChip(selected = targetDoctorId == doc.id, onClick = { targetDoctorId = doc.id }, label = { Text(doc.name) })
                    }
                }
                OutlinedTextField(
                    value = targetDate,
                    onValueChange = { targetDate = it.filter { c -> c.isDigit() || c == '-' }.take(10) },
                    label = { Text("Destination date (YYYY-MM-DD)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = reason,
                    onValueChange = { reason = it.take(200) },
                    label = { Text("Reason (min 3 characters)") },
                    minLines = 2,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            Button(
                enabled = !isBusy && targetDoctorId.isNotBlank() && QueueBusinessRules.isValidDateKey(targetDate) && reason.trim().length >= 3,
                onClick = { onConfirm(targetDoctorId, targetDate, reason.trim()) },
            ) { Text("Reassign") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
internal fun PaymentAndArrivalVerificationDialog(
    appointment: Appointment,
    isBusy: Boolean,
    onDismiss: () -> Unit,
    onSave: (Boolean, PaymentStatus, PaymentMethod, Long, Long, String) -> Unit,
) {
    var arrived by remember { mutableStateOf(true) }
    var paymentStatus by remember { mutableStateOf(PaymentStatus.VERIFIED) }
    var paymentMethod by remember {
        mutableStateOf(if (appointment.paymentMethodEnum() == PaymentMethod.CASH) PaymentMethod.CASH else PaymentMethod.UPI)
    }
    var paidAmountText by remember {
        mutableStateOf((if (appointment.paidAmountInr > 0L) appointment.paidAmountInr else appointment.advanceAmountInr).toString())
    }
    var refundedAmountText by remember {
        mutableStateOf((if (appointment.refundedAmountInr > 0L) appointment.refundedAmountInr else appointment.paidAmountInr).toString())
    }
    var paymentRefText by remember { mutableStateOf(appointment.paymentReference) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Verify ${appointment.queueLabel()} — ${appointment.patientName}") },
        text = {
            Column(modifier = Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    text = "Updates existing token ${appointment.queueLabel()} (${appointment.bookingRef}).",
                    style = MaterialTheme.typography.bodySmall,
                    color = StatusInTownDarkGreen,
                    fontWeight = FontWeight.Medium,
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Patient Arrived at Clinic", style = MaterialTheme.typography.bodyMedium)
                    Switch(checked = arrived, onCheckedChange = { arrived = it })
                }
                Text("Payment Verification Status", style = MaterialTheme.typography.labelLarge)
                Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf(
                        PaymentStatus.VERIFIED,
                        PaymentStatus.PENDING,
                        PaymentStatus.NOT_RECEIVED,
                        PaymentStatus.REFUNDED,
                        PaymentStatus.REVERSED,
                    ).forEach { st ->
                        FilterChip(selected = paymentStatus == st, onClick = { paymentStatus = st }, label = { Text(st.name) })
                    }
                }
                Text("Payment Mode", style = MaterialTheme.typography.labelLarge)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf(PaymentMethod.UPI, PaymentMethod.CASH, PaymentMethod.NONE).forEach { m ->
                        FilterChip(selected = paymentMethod == m, onClick = { paymentMethod = m }, label = { Text(m.name) })
                    }
                }
                OutlinedTextField(
                    value = paidAmountText,
                    onValueChange = { paidAmountText = it.filter { c -> c.isDigit() }.take(5) },
                    label = { Text("Amount (INR)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (paymentStatus.isRefundedOrReversed()) {
                    OutlinedTextField(
                        value = refundedAmountText,
                        onValueChange = { refundedAmountText = it.filter { c -> c.isDigit() }.take(5) },
                        label = { Text("Refunded / Reversed Amount (INR)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                OutlinedTextField(
                    value = paymentRefText,
                    onValueChange = { paymentRefText = it.take(80) },
                    label = { Text("UPI Ref / Receipt Note (optional)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    val amt = paidAmountText.toLongOrNull() ?: 0L
                    val refundAmt = if (paymentStatus.isRefundedOrReversed()) refundedAmountText.toLongOrNull() ?: amt else 0L
                    onSave(arrived, paymentStatus, paymentMethod, amt, refundAmt, paymentRefText.trim())
                },
                enabled = !isBusy,
                modifier = Modifier.testTag("confirm_payment_verification_button"),
            ) { Text("Save Verification") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@Composable
internal fun WalkInRegistrationDialog(
    clinic: Clinic,
    activeDoctors: List<DoctorProfile>,
    initialDoctorId: String,
    dateKey: String,
    doctorAvailabilityPlans: List<DoctorAvailabilityPlan>,
    clinicPlansByDate: Map<String, AvailabilityPlan>,
    existingAppointments: List<Appointment>,
    isBusy: Boolean,
    strings: LocalizedStrings,
    onDismiss: () -> Unit,
    onSubmit: (
        String, String, String, String, MobileOwnership, PaymentMethod, Boolean, Long, OverrideType, String
    ) -> Unit,
) {
    var chosenDoctorId by remember { mutableStateOf(initialDoctorId) }
    val chosenDoctor = activeDoctors.firstOrNull { it.id == chosenDoctorId } ?: activeDoctors.firstOrNull()
    val chosenDoctorPlans = remember(doctorAvailabilityPlans, chosenDoctorId) {
        doctorAvailabilityPlans.filter { it.doctorId == chosenDoctorId }.associateBy { it.dateKey }
    }
    val chosenDoctorBookedCount = remember(existingAppointments, chosenDoctorId) {
        existingAppointments.count { it.doctorId == chosenDoctorId && it.queueStatusEnum() != QueueStatus.CANCELLED }
    }
    val dateEval = remember(clinic, chosenDoctor, dateKey, chosenDoctorPlans, clinicPlansByDate, chosenDoctorBookedCount) {
        QueueBusinessRules.evaluateDoctorDateAvailability(
            clinic = clinic,
            doctor = chosenDoctor,
            dateKey = dateKey,
            doctorPlansByDate = chosenDoctorPlans,
            clinicPlansByDate = clinicPlansByDate,
            currentBookedCountForDate = chosenDoctorBookedCount,
        )
    }
    val requiredOverride = dateEval.requiredWalkInOverride

    var name by remember { mutableStateOf("") }
    var mobile by remember { mutableStateOf("") }
    var village by remember { mutableStateOf("") }
    var method by remember { mutableStateOf(PaymentMethod.CASH) }
    var paymentVerified by remember { mutableStateOf(true) }
    var amountText by remember { mutableStateOf(clinic.minAdvanceInr.toString()) }
    var overrideConfirmed by remember { mutableStateOf(false) }
    var overrideReason by remember { mutableStateOf("") }
    var errorText by remember { mutableStateOf<String?>(null) }
    var submitting by remember { mutableStateOf(false) }

    val needsOverride = requiredOverride != OverrideType.NONE
    val possibleExistingEntries = remember(mobile, name, existingAppointments) {
        val normalizedMobile = QueueBusinessRules.normalizeMobile(mobile)
        if (normalizedMobile.length != 10) emptyList()
        else existingAppointments.filter { QueueBusinessRules.normalizeMobile(it.mobileNumber) == normalizedMobile }.take(4)
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("${strings.registerWalkIn} ($dateKey)") },
        text = {
            Column(modifier = Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Select Doctor", style = MaterialTheme.typography.labelLarge)
                Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    activeDoctors.forEach { doc ->
                        FilterChip(selected = chosenDoctorId == doc.id, onClick = { chosenDoctorId = doc.id }, label = { Text(doc.name) })
                    }
                }
                OutlinedTextField(value = name, onValueChange = { name = it; errorText = null }, label = { Text(strings.patientFullName) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("walkin_name_input"))
                OutlinedTextField(value = mobile, onValueChange = { mobile = it.filter { c -> c.isDigit() }.take(10); errorText = null }, label = { Text(strings.mobileNumberLabel) }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone), singleLine = true, modifier = Modifier.fillMaxWidth().testTag("walkin_mobile_input"))
                if (possibleExistingEntries.isNotEmpty()) {
                    Surface(color = StatusWarningContainer, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text("Existing entries with this mobile number", style = MaterialTheme.typography.labelLarge, color = StatusWarningAmber)
                            possibleExistingEntries.forEach { existing ->
                                Text("${existing.patientName} · ${existing.queueLabel()} · ${existing.doctorName.ifBlank { "Unassigned" }}", style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                }
                OutlinedTextField(value = village, onValueChange = { village = it; errorText = null }, label = { Text(strings.villageTownLabel) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("walkin_village_input"))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(selected = method == PaymentMethod.CASH, onClick = { method = PaymentMethod.CASH }, label = { Text("Cash") })
                    FilterChip(selected = method == PaymentMethod.UPI, onClick = { method = PaymentMethod.UPI }, label = { Text("UPI") })
                }
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("Payment Received Now", style = MaterialTheme.typography.bodyMedium)
                    Switch(checked = paymentVerified, onCheckedChange = { paymentVerified = it })
                }
                if (paymentVerified) {
                    OutlinedTextField(value = amountText, onValueChange = { amountText = it.filter { c -> c.isDigit() }.take(5) }, label = { Text("Amount (INR)") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), singleLine = true, modifier = Modifier.fillMaxWidth())
                }

                if (needsOverride) {
                    Surface(color = StatusWarningContainer, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Icon(Icons.Filled.Warning, contentDescription = null, tint = StatusWarningAmber)
                                Text("${strings.overrideRequiredTitle}: ${requiredOverride.name}", style = MaterialTheme.typography.labelLarge, color = StatusWarningAmber)
                            }
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                Text("Authorize Operational Override", style = MaterialTheme.typography.bodySmall)
                                Switch(checked = overrideConfirmed, onCheckedChange = { overrideConfirmed = it })
                            }
                            if (overrideConfirmed) {
                                OutlinedTextField(value = overrideReason, onValueChange = { overrideReason = it.take(200); errorText = null }, label = { Text(strings.overrideReasonHint) }, modifier = Modifier.fillMaxWidth().testTag("walkin_override_reason_input"))
                            }
                        }
                    }
                }

                if (errorText != null) {
                    Surface(color = StatusUnavailableContainer, shape = RoundedCornerShape(8.dp), modifier = Modifier.fillMaxWidth()) {
                        Text(errorText.orEmpty(), color = StatusUnavailableRed, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(8.dp))
                    }
                }
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    when {
                        chosenDoctor == null -> errorText = "Select an active doctor."
                        !QueueBusinessRules.isValidPatientName(name) -> errorText = "Enter valid patient name."
                        !QueueBusinessRules.isValidIndianMobile(mobile) -> errorText = "Enter valid 10-digit Indian mobile."
                        !QueueBusinessRules.isValidVillageOrTown(village) -> errorText = "Enter village or town."
                        needsOverride && !overrideConfirmed -> errorText = "Explicit override required."
                        needsOverride && overrideReason.trim().length < 3 -> errorText = "Enter override justification (min 3 characters)."
                        submitting -> Unit
                        else -> {
                            submitting = true
                            onSubmit(
                                chosenDoctor.id, name, mobile, village, MobileOwnership.PATIENT_OWN,
                                method, paymentVerified, amountText.toLongOrNull() ?: clinic.minAdvanceInr,
                                if (needsOverride) requiredOverride else OverrideType.NONE,
                                if (needsOverride) overrideReason.trim() else "",
                            )
                        }
                    }
                },
                enabled = !isBusy && !submitting,
                modifier = Modifier.testTag("submit_walkin_button"),
            ) { Text(if (submitting) "Registering…" else "Issue Doctor Queue Token") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

internal fun shiftReportMonth(monthKey: String, offset: Int): String {
    val parts = monthKey.split("-")
    val year = parts.getOrNull(0)?.toIntOrNull() ?: return monthKey
    val month = parts.getOrNull(1)?.toIntOrNull()?.takeIf { it in 1..12 } ?: return monthKey
    val absoluteMonth = year * 12 + (month - 1) + offset
    val nextYear = Math.floorDiv(absoluteMonth, 12)
    val nextMonth = Math.floorMod(absoluteMonth, 12) + 1
    return "%04d-%02d".format(nextYear, nextMonth)
}

internal fun shareMonthlyOperationsReport(
    context: Context,
    clinicName: String,
    monthKey: String,
    appointments: List<Appointment>,
    doctors: List<DoctorProfile>,
    previousMonthKey: String,
    previousMonthAppointments: List<Appointment>,
) {
    val currentSummary = QueueBusinessRules.computeDailyCollectionSummary(appointments, doctors)
    val previousSummary = QueueBusinessRules.computeDailyCollectionSummary(previousMonthAppointments, doctors)
    val report = buildString {
        appendLine("$clinicName — MONTHLY OPERATIONS SUMMARY")
        appendLine("Reporting month: $monthKey (vs $previousMonthKey)")
        appendLine("Total visits: ${currentSummary.totalAppointments} vs ${previousSummary.totalAppointments}")
        appendLine("Net verified collected: ₹${currentSummary.netVerifiedInr} vs ₹${previousSummary.netVerifiedInr}")
        appendLine("Cash verified: ₹${currentSummary.verifiedCashInr} · UPI verified: ₹${currentSummary.verifiedUpiInr}")
        appendLine("Pending excluded: ₹${currentSummary.pendingExpectedInr} · Refunded/Reversed: ₹${currentSummary.refundedInr}")
    }
    val intent = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_SUBJECT, "$clinicName Monthly Summary — $monthKey")
        putExtra(Intent.EXTRA_TEXT, report)
    }
    context.startActivity(Intent.createChooser(intent, "Share monthly summary"))
}
