package com.example.ui.receptionist

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PersonAdd
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.ScrollableTabRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.domain.Appointment
import com.example.domain.AuditLog
import com.example.domain.AvailabilityPlan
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
import com.example.ui.components.EmptyNoClinicCard

@Composable
fun ReceptionistScreen(
    clinic: Clinic?,
    currentUserId: String,
    currentUserEmail: String,
    hasReceptionAccess: Boolean,
    selectedDateKey: String,
    allStaffAppointments: List<Appointment>,
    doctorAvailabilityPlans: List<DoctorAvailabilityPlan>,
    availabilityPlans: List<AvailabilityPlan>,
    auditLogs: List<AuditLog>,
    doctors: List<DoctorProfile>,
    isBusy: Boolean,
    strings: LocalizedStrings,
    onSelectDate: (String) -> Unit,
    onRegisterWalkIn: (
        clinic: Clinic,
        dateKey: String,
        patientName: String,
        mobile: String,
        village: String,
        ownership: MobileOwnership,
        paymentMethod: PaymentMethod,
        paymentVerified: Boolean,
        paidAmount: Long,
        overrideType: OverrideType,
        overrideReason: String,
        doctorId: String,
    ) -> Unit,
    onVerifyArrivalAndPayment: (
        clinic: Clinic,
        appointment: Appointment,
        arrived: Boolean,
        paymentStatus: PaymentStatus,
        paymentMethod: PaymentMethod,
        paidAmount: Long,
        refundedAmountInr: Long,
        paymentReference: String,
    ) -> Unit,
    onReassignAppointment: (Clinic, Appointment, String, String, String) -> Unit,
    onMarkAbsent: (Clinic, Appointment) -> Unit,
    onMarkReturned: (Clinic, Appointment) -> Unit,
    onCloseDailyRegister: (Clinic, String, List<Appointment>) -> Unit,
    onNavigateToAdmin: () -> Unit,
) {
    if (clinic == null) {
        Box(modifier = Modifier.fillMaxSize().padding(16.dp), contentAlignment = Alignment.TopCenter) {
            EmptyNoClinicCard(strings, onNavigateToAdmin, Modifier.widthIn(max = 600.dp))
        }
        return
    }

    if (!hasReceptionAccess) {
        Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            Card(modifier = Modifier.widthIn(max = 520.dp)) {
                Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Receptionist Access Required", style = MaterialTheme.typography.titleLarge)
                    Text(
                        text = "Your account is not authorized as reception staff for ${clinic.clinicName}. Ask the clinic administrator to add your UID or email under Receptionists.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        return
    }

    val context = LocalContext.current
    var selectedTab by rememberSaveable { mutableIntStateOf(0) }
    var reportMonthKey by rememberSaveable(selectedDateKey.take(7)) { mutableStateOf(selectedDateKey.take(7)) }
    var searchQuery by rememberSaveable { mutableStateOf("") }
    var doctorFilter by rememberSaveable(clinic.id) { mutableStateOf("ALL") }
    var showWalkInDialog by remember { mutableStateOf(false) }
    var showCloseRegisterConfirmation by remember { mutableStateOf(false) }
    var verifyingAppt by remember { mutableStateOf<Appointment?>(null) }
    var reassignTarget by remember { mutableStateOf<Appointment?>(null) }
    var closingChecklistDone by remember(selectedDateKey) { mutableStateOf(setOf<String>()) }

    val dailyClosure = remember(auditLogs, selectedDateKey) {
        auditLogs.firstOrNull { it.action == "DAILY_REGISTER_CLOSED" && it.targetId == selectedDateKey }
    }
    val dayAppointmentsAllDoctors = remember(allStaffAppointments, selectedDateKey) {
        allStaffAppointments.filter { it.operatingDate == selectedDateKey }
    }
    val dayAppointments = remember(dayAppointmentsAllDoctors, doctorFilter) {
        when (doctorFilter) {
            "ALL" -> dayAppointmentsAllDoctors
            "UNASSIGNED" -> dayAppointmentsAllDoctors.filter { it.doctorId.isBlank() }
            else -> dayAppointmentsAllDoctors.filter { it.doctorId == doctorFilter }
        }
    }
    val searchedAppointments = remember(dayAppointments, searchQuery) {
        QueueBusinessRules.searchAppointments(dayAppointments, searchQuery)
    }

    val activeDoctors = remember(doctors) { doctors.filter { it.active && !it.isRemoved } }
    var walkInDoctorId by rememberSaveable(clinic.id) { mutableStateOf(activeDoctors.firstOrNull()?.id.orEmpty()) }
    LaunchedEffect(activeDoctors, doctorFilter) {
        if (doctorFilter != "ALL" && doctorFilter != "UNASSIGNED" && activeDoctors.any { it.id == doctorFilter }) {
            walkInDoctorId = doctorFilter
        } else if (activeDoctors.none { it.id == walkInDoctorId }) {
            walkInDoctorId = activeDoctors.firstOrNull()?.id.orEmpty()
        }
    }
    val walkInDoctor = activeDoctors.firstOrNull { it.id == walkInDoctorId }
    val clinicPlansByDate = remember(availabilityPlans) { availabilityPlans.associateBy { it.dateKey } }
    val upcomingDates = remember { QueueBusinessRules.upcomingIstDateKeys(7) }
    val collectionSummary = remember(dayAppointments, doctors) {
        QueueBusinessRules.computeDailyCollectionSummary(dayAppointments, doctors)
    }

    if (showWalkInDialog && walkInDoctor != null) {
        WalkInRegistrationDialog(
            clinic = clinic,
            activeDoctors = activeDoctors,
            initialDoctorId = walkInDoctor.id,
            dateKey = selectedDateKey,
            doctorAvailabilityPlans = doctorAvailabilityPlans,
            clinicPlansByDate = clinicPlansByDate,
            existingAppointments = dayAppointmentsAllDoctors,
            isBusy = isBusy,
            strings = strings,
            onDismiss = { showWalkInDialog = false },
            onSubmit = { docId, name, mobile, village, ownership, method, verified, amount, overrideType, reason ->
                walkInDoctorId = docId
                onRegisterWalkIn(clinic, selectedDateKey, name, mobile, village, ownership, method, verified, amount, overrideType, reason, docId)
                showWalkInDialog = false
            },
        )
    }

    if (showCloseRegisterConfirmation) {
        AlertDialog(
            onDismissRequest = { if (!isBusy) showCloseRegisterConfirmation = false },
            title = { Text("Confirm Daily Register Closure") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Recording clinic-wide close for $selectedDateKey.")
                    Text("Appointments: ${dayAppointmentsAllDoctors.size}")
                    Text("Verified received: ₹${QueueBusinessRules.computeDailyCollectionSummary(dayAppointmentsAllDoctors, doctors).netVerifiedInr}")
                    Text("This creates an immutable audit entry. It does not change appointments or payments.")
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        showCloseRegisterConfirmation = false
                        onCloseDailyRegister(clinic, selectedDateKey, dayAppointmentsAllDoctors)
                    },
                    enabled = !isBusy,
                    modifier = Modifier.testTag("confirm_daily_register_closure"),
                ) { Text("Confirm Closure") }
            },
            dismissButton = { TextButton(onClick = { showCloseRegisterConfirmation = false }, enabled = !isBusy) { Text("Go back") } },
        )
    }

    verifyingAppt?.let { targetToVerify ->
        PaymentAndArrivalVerificationDialog(
            appointment = targetToVerify,
            isBusy = isBusy,
            onDismiss = { verifyingAppt = null },
            onSave = { arrived, payStatus, method, amount, refunded, reference ->
                onVerifyArrivalAndPayment(clinic, targetToVerify, arrived, payStatus, method, amount, refunded, reference)
                verifyingAppt = null
            },
        )
    }

    reassignTarget?.let { target ->
        ReassignAppointmentDialog(
            appointment = target,
            doctors = activeDoctors,
            isBusy = isBusy,
            onDismiss = { reassignTarget = null },
            onConfirm = { newDoctorId, newDate, reason ->
                onReassignAppointment(clinic, target, newDoctorId, newDate, reason)
                reassignTarget = null
            },
        )
    }

    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Column(modifier = Modifier.widthIn(max = 720.dp).fillMaxSize()) {
            ScrollableTabRow(selectedTabIndex = selectedTab, edgePadding = 8.dp) {
                Tab(selected = selectedTab == 0, onClick = { selectedTab = 0 }, text = { Text(strings.liveDeskTab) })
                Tab(selected = selectedTab == 1, onClick = { selectedTab = 1 }, text = { Text(strings.dailyRegisterTab) })
                Tab(selected = selectedTab == 2, onClick = { selectedTab = 2 }, text = { Text(strings.dailyCollectionTab) })
                Tab(selected = selectedTab == 3, onClick = { selectedTab = 3 }, text = { Text(strings.auditTrailTab) })
            }

            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                item(key = "reception_summary") {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("Filter Queue & Reports by Doctor", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                        Row(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            FilterChip(selected = doctorFilter == "ALL", onClick = { doctorFilter = "ALL" }, label = { Text("All Doctors") })
                            doctors.filter { !it.isRemoved }.forEach { doctor ->
                                FilterChip(selected = doctorFilter == doctor.id, onClick = { doctorFilter = doctor.id }, label = { Text("${doctor.displayCode()} ${doctor.name}") })
                            }
                            FilterChip(selected = doctorFilter == "UNASSIGNED", onClick = { doctorFilter = "UNASSIGNED" }, label = { Text("Unassigned") })
                        }
                        Row(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            upcomingDates.forEach { dKey ->
                                FilterChip(selected = dKey == selectedDateKey, onClick = { onSelectDate(dKey) }, label = { Text(QueueBusinessRules.formatShortDateDisplay(dKey)) })
                            }
                        }
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            ReceptionMetric("Total", dayAppointments.size.toString(), Modifier.weight(1f))
                            ReceptionMetric("In Chamber", dayAppointments.count { it.queueStatusEnum() == QueueStatus.IN_CONSULTATION }.toString(), Modifier.weight(1f))
                        }
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            ReceptionMetric("Done", dayAppointments.count { it.queueStatusEnum() == QueueStatus.COMPLETED }.toString(), Modifier.weight(1f))
                            ReceptionMetric("Collected", "₹${collectionSummary.netVerifiedInr}", Modifier.weight(1f))
                        }
                        if (selectedTab in listOf(0, 1)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                OutlinedTextField(
                                    value = searchQuery,
                                    onValueChange = { searchQuery = it },
                                    placeholder = { Text(strings.searchPlaceholder) },
                                    leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                                    singleLine = true,
                                    modifier = Modifier.weight(1f).testTag("reception_search_input"),
                                )
                                Button(
                                    onClick = { showWalkInDialog = true },
                                    enabled = !isBusy && walkInDoctor != null,
                                    modifier = Modifier.heightIn(min = 54.dp).testTag("open_walkin_dialog_button"),
                                ) {
                                    Icon(Icons.Filled.PersonAdd, contentDescription = null)
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text("Walk-in")
                                }
                            }
                            if (activeDoctors.isEmpty()) {
                                Text("Add or activate a doctor in Admin to register walk-ins.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                            }
                        }
                    }
                }

                when (selectedTab) {
                    0 -> {
                        val activeList = searchedAppointments.filter {
                            it.queueStatusEnum() != QueueStatus.COMPLETED && it.queueStatusEnum() != QueueStatus.CANCELLED
                        }
                        if (activeList.isEmpty()) {
                            item(key = "live_desk_empty") {
                                Card(modifier = Modifier.fillMaxWidth()) {
                                    Text(
                                        text = "No matching active bookings for $selectedDateKey. Unassigned / Historical records remain untouched.",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.padding(16.dp),
                                    )
                                }
                            }
                        } else {
                            items(activeList, key = { it.id }) { appt ->
                                ReceptionAppointmentCard(
                                    appointment = appt,
                                    doctorLabel = appt.doctorName.ifBlank { doctors.firstOrNull { it.id == appt.doctorId }?.name ?: "Unassigned / Historical" },
                                    isBusy = isBusy,
                                    strings = strings,
                                    onVerify = { verifyingAppt = appt },
                                    onReassign = if (appt.doctorId.isNotBlank() && appt.queueStatusEnum() !in setOf(QueueStatus.COMPLETED, QueueStatus.CANCELLED, QueueStatus.IN_CONSULTATION)) {
                                        { reassignTarget = appt }
                                    } else null,
                                    onMarkAbsent = { onMarkAbsent(clinic, appt) },
                                    onMarkReturned = { onMarkReturned(clinic, appt) },
                                )
                            }
                        }
                    }

                    1 -> {
                        item(key = "daily_closing_checklist") {
                            val tasks = listOf(
                                "Review arrivals and queue status for every doctor" to "queues",
                                "Check pending / initiated payment records" to "pending",
                                "Confirm verified UPI and cash entries match receipts" to "receipts",
                                "Review refunded, reversed, cancelled, and not-received records" to "exceptions",
                                "Check Unassigned / Historical entries and audit trail" to "audit",
                            )
                            Card(
                                modifier = Modifier.fillMaxWidth().testTag("daily_closing_checklist"),
                                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                            ) {
                                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Text("Reception Closing Checklist ($selectedDateKey)", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                                    tasks.forEach { task ->
                                        Row(
                                            modifier = Modifier.fillMaxWidth().testTag("closing_task_${task.second}"),
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Checkbox(
                                                checked = task.second in closingChecklistDone,
                                                enabled = dailyClosure == null,
                                                onCheckedChange = { checked ->
                                                    closingChecklistDone = if (checked) closingChecklistDone + task.second else closingChecklistDone - task.second
                                                },
                                            )
                                            Text(task.first, style = MaterialTheme.typography.bodyMedium)
                                        }
                                    }
                                    if (dailyClosure == null) {
                                        Button(
                                            onClick = { showCloseRegisterConfirmation = true },
                                            enabled = !isBusy && closingChecklistDone.size == tasks.size,
                                            modifier = Modifier.fillMaxWidth().testTag("record_daily_register_closure"),
                                        ) { Text("Review & Record Daily Closure") }
                                    } else {
                                        Surface(color = MaterialTheme.colorScheme.surface, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth().testTag("daily_register_closed")) {
                                            Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                                Text("DAILY REGISTER CLOSED", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold)
                                                Text("Recorded by UID ${dailyClosure.actorUid}", style = MaterialTheme.typography.bodySmall)
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        item(key = "monthly_operations_report") {
                            val monthKey = reportMonthKey
                            val previousMonthKey = remember(monthKey) { shiftReportMonth(monthKey, -1) }
                            val monthAppointments = remember(allStaffAppointments, monthKey) {
                                allStaffAppointments.filter { it.operatingDate.startsWith(monthKey) }
                            }
                            val previousMonthAppointments = remember(allStaffAppointments, previousMonthKey) {
                                allStaffAppointments.filter { it.operatingDate.startsWith(previousMonthKey) }
                            }
                            val currentVerified = QueueBusinessRules.computeDailyCollectionSummary(monthAppointments, doctors).netVerifiedInr
                            val previousVerified = QueueBusinessRules.computeDailyCollectionSummary(previousMonthAppointments, doctors).netVerifiedInr
                            Card(modifier = Modifier.fillMaxWidth().testTag("monthly_operations_report"), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
                                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Text("Monthly Clinic Operations Report", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                        OutlinedButton(onClick = { reportMonthKey = shiftReportMonth(monthKey, -1) }) { Text("Previous") }
                                        Text(monthKey, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                                        OutlinedButton(onClick = { reportMonthKey = shiftReportMonth(monthKey, 1) }) { Text("Next") }
                                    }
                                    Text("${monthAppointments.size} records vs ${previousMonthAppointments.size} ($previousMonthKey)", style = MaterialTheme.typography.bodyMedium)
                                    Text("Verified collected: ₹$currentVerified vs ₹$previousVerified", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                                    Button(
                                        onClick = { shareMonthlyOperationsReport(context, clinic.clinicName, monthKey, monthAppointments, doctors, previousMonthKey, previousMonthAppointments) },
                                        modifier = Modifier.fillMaxWidth(),
                                    ) { Text("Share Monthly Summary") }
                                }
                            }
                        }

                        if (searchedAppointments.isEmpty()) {
                            item(key = "register_empty") {
                                Card(modifier = Modifier.fillMaxWidth()) {
                                    Text(text = "No appointments recorded in Daily Register for $selectedDateKey.", style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(16.dp))
                                }
                            }
                        } else {
                            items(searchedAppointments, key = { "reg_${it.id}" }) { appt ->
                                ReceptionAppointmentCard(
                                    appointment = appt,
                                    doctorLabel = appt.doctorName.ifBlank { doctors.firstOrNull { it.id == appt.doctorId }?.name ?: "Unassigned / Historical" },
                                    isBusy = isBusy,
                                    strings = strings,
                                    onVerify = { verifyingAppt = appt },
                                    onReassign = null,
                                    onMarkAbsent = { onMarkAbsent(clinic, appt) },
                                    onMarkReturned = { onMarkReturned(clinic, appt) },
                                )
                            }
                        }
                    }

                    2 -> {
                        item(key = "daily_collection_summary_card") {
                            DailyCollectionSummaryCard(
                                clinic = clinic,
                                selectedDateKey = selectedDateKey,
                                doctorFilter = doctorFilter,
                                doctors = doctors,
                                collectionSummary = collectionSummary,
                                currentUserEmail = currentUserEmail,
                                currentUserId = currentUserId,
                                isBusy = isBusy,
                                strings = strings,
                            )
                        }
                        if (collectionSummary.doctorBreakdowns.isNotEmpty()) {
                            item(key = "collection_doctor_breakdown") {
                                DoctorCollectionBreakdownCard(collectionSummary)
                            }
                        }
                        if (collectionSummary.itemizedRecords.isEmpty()) {
                            item(key = "collection_empty") {
                                Card(modifier = Modifier.fillMaxWidth()) {
                                    Text("No itemized records for $selectedDateKey.", modifier = Modifier.padding(16.dp))
                                }
                            }
                        } else {
                            items(collectionSummary.itemizedRecords, key = { "col_${it.id}" }) { appt ->
                                CollectionLedgerRowCard(appt, strings)
                            }
                        }
                    }

                    3 -> {
                        if (auditLogs.isEmpty()) {
                            item(key = "audit_empty") {
                                Card(modifier = Modifier.fillMaxWidth()) {
                                    Text(
                                        text = "Operational overrides, payment verifications, consultation actions, and availability changes will appear here.",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.padding(16.dp),
                                    )
                                }
                            }
                        } else {
                            items(auditLogs, key = { it.id }) { log ->
                                Card(modifier = Modifier.fillMaxWidth()) {
                                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                            Text(log.action, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                                            Text(log.actorRole, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        }
                                        Text(log.details, style = MaterialTheme.typography.bodyMedium)
                                    }
                                }
                            }
                        }
                    }
                }

                item { Spacer(modifier = Modifier.height(16.dp)) }
            }
        }
    }
}
