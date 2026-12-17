package com.example.ui.doctor

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.DeleteSweep
import androidx.compose.material.icons.filled.MedicalServices
import androidx.compose.material.icons.filled.MoreTime
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PersonOff
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.PriorityHigh
import androidx.compose.material.icons.filled.Replay
import androidx.compose.material.icons.filled.StopCircle
import androidx.compose.material.icons.filled.VolumeUp
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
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
import com.example.domain.AvailabilityStatus
import com.example.domain.Clinic
import com.example.domain.ConsultationStatus
import com.example.domain.DoctorAvailabilityPlan
import com.example.domain.DoctorLocationStatus
import com.example.domain.DoctorProfile
import com.example.domain.QueueBusinessRules
import com.example.domain.QueueStatus
import com.example.localization.LocalizedStrings
import com.example.ui.components.BlinkingInTownIndicator
import com.example.ui.components.EmptyNoClinicCard
import com.example.ui.components.PaymentStatusChip
import com.example.ui.components.QueueStatusChip
import com.example.ui.components.QueueTokenPill
import com.example.ui.theme.StatusConsultationActive
import com.example.ui.theme.StatusConsultationContainer
import com.example.ui.theme.StatusInTownDarkGreen
import com.example.ui.theme.StatusUnavailableContainer
import com.example.ui.theme.StatusUnavailableRed
import com.example.ui.theme.StatusWarningAmber
import com.example.ui.theme.StatusWarningContainer
import com.example.ui.theme.TokenMonoFontFamily

@Composable
fun DoctorDashboardScreen(
    clinic: Clinic?,
    currentUserId: String,
    currentUserEmail: String,
    hasAdminAccess: Boolean,
    hasDoctorAccess: Boolean,
    doctors: List<DoctorProfile>,
    linkedDoctorProfile: DoctorProfile?,
    selectedDateKey: String,
    allStaffAppointments: List<Appointment>,
    doctorAvailabilityPlans: List<DoctorAvailabilityPlan>,
    isBusy: Boolean,
    strings: LocalizedStrings,
    onSelectDate: (String) -> Unit,
    onStartConsultation: (Clinic, Appointment, Appointment?, DoctorProfile?) -> Unit,
    onCompleteConsultation: (Clinic, Appointment, DoctorProfile?) -> Unit,
    onUpdateSessionState: (Clinic, ConsultationStatus, String, String?, DoctorProfile?) -> Unit,
    onMarkAbsent: (Clinic, Appointment, DoctorProfile?) -> Unit,
    onMarkAbsentReturned: (Clinic, Appointment) -> Unit,
    onToggleEmergency: (Clinic, Appointment) -> Unit,
    onUpdateDoctorLocation: (Clinic, DoctorLocationStatus, DoctorProfile?) -> Unit,
    onSaveDoctorAvailabilityPlan: (Clinic, DoctorProfile, String, String, AvailabilityStatus, String, String) -> Unit,
    onResetDoctorAvailabilityPlan: (Clinic, DoctorProfile, List<String>) -> Unit,
    onNavigateToAdmin: () -> Unit,
    onNotifyNextPatients: (Clinic, DoctorProfile?, String, List<Appointment>) -> Unit = { _, _, _, _ -> },
    onSendManualVoiceAlert: (Clinic, Appointment, DoctorProfile?) -> Unit = { _, _, _ -> },
) {
    val context = LocalContext.current

    if (clinic == null) {
        Box(modifier = Modifier.fillMaxSize().padding(16.dp), contentAlignment = Alignment.TopCenter) {
            EmptyNoClinicCard(strings, onNavigateToAdmin, Modifier.widthIn(max = 600.dp))
        }
        return
    }

    if (!hasDoctorAccess) {
        Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            Card(modifier = Modifier.widthIn(max = 520.dp)) {
                Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("Doctor Access Required", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                    Text(
                        text = "Your account is not yet linked to a doctor profile at ${clinic.clinicName}. Share your UID with the clinic administrator to link your individual doctor dashboard.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text("Signed in: $currentUserEmail", style = MaterialTheme.typography.bodySmall)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = currentUserId,
                            style = MaterialTheme.typography.bodySmall.copy(fontFamily = TokenMonoFontFamily),
                            modifier = Modifier.weight(1f),
                        )
                        IconButton(onClick = {
                            val cb = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                            cb.setPrimaryClip(ClipData.newPlainText("Doctor UID", currentUserId))
                            Toast.makeText(context, "UID copied", Toast.LENGTH_SHORT).show()
                        }) {
                            Icon(Icons.Filled.ContentCopy, contentDescription = "Copy UID")
                        }
                    }
                }
            }
        }
        return
    }

    val selectableDoctors = remember(doctors, linkedDoctorProfile, hasAdminAccess) {
        val nonRemoved = doctors.filter { !it.isRemoved }
        if (hasAdminAccess) QueueBusinessRules.sortDoctorsWithDoctor1First(nonRemoved)
        else listOfNotNull(linkedDoctorProfile?.takeIf { !it.isRemoved })
    }
    var selectedDoctorId by rememberSaveable(clinic.id, linkedDoctorProfile?.id) {
        mutableStateOf(linkedDoctorProfile?.id ?: selectableDoctors.firstOrNull()?.id.orEmpty())
    }
    val activeDoctor = remember(selectableDoctors, selectedDoctorId, linkedDoctorProfile) {
        selectableDoctors.firstOrNull { it.id == selectedDoctorId }
            ?: linkedDoctorProfile
            ?: selectableDoctors.firstOrNull()
    }

    // Strict per-doctor isolation in UI: non-owner doctor ONLY sees their own appointments.
    val scopedAppointments = remember(allStaffAppointments, activeDoctor, hasAdminAccess, selectedDateKey) {
        allStaffAppointments.filter { appt ->
            appt.operatingDate == selectedDateKey && when {
                activeDoctor == null -> hasAdminAccess
                appt.doctorId.isNotBlank() -> appt.doctorId == activeDoctor.id
                else -> hasAdminAccess // Historical unassigned records only shown to clinic owner/admin
            }
        }
    }
    val activeQueue = remember(scopedAppointments) {
        QueueBusinessRules.filterDoctorActiveQueue(scopedAppointments)
    }
    val completedCount = remember(scopedAppointments) {
        scopedAppointments.count { it.queueStatusEnum() == QueueStatus.COMPLETED }
    }
    val currentAppointmentId = activeDoctor?.currentAppointmentId ?: clinic.currentAppointmentId
    val currentInChamber = remember(activeQueue, currentAppointmentId) {
        activeQueue.firstOrNull { it.queueStatusEnum() == QueueStatus.IN_CONSULTATION }
            ?: activeQueue.firstOrNull { it.id == currentAppointmentId && it.queueStatusEnum() != QueueStatus.COMPLETED }
    }
    val nextEligible = remember(activeQueue) {
        QueueBusinessRules.findNextEligiblePatient(activeQueue)
    }
    val waitingList = remember(activeQueue) {
        activeQueue.filter { it.queueStatusEnum() == QueueStatus.WAITING }
    }
    val upcomingDates = remember { QueueBusinessRules.upcomingIstDateKeys(7) }

    val sessionStatus = activeDoctor?.consultationEnum() ?: clinic.consultationEnum()
    val locationStatus = activeDoctor?.locationEnum() ?: clinic.locationEnum()

    var showExtendDialog by remember { mutableStateOf(false) }
    var extendNoteInput by remember(activeDoctor?.id) {
        mutableStateOf(activeDoctor?.extendedHoursNote?.ifBlank { clinic.extendedHoursNote } ?: clinic.extendedHoursNote)
    }

    // Per-doctor Future availability form state
    var planStartDate by rememberSaveable { mutableStateOf(QueueBusinessRules.upcomingIstDateKeys(2).last()) }
    var planEndDate by rememberSaveable { mutableStateOf(QueueBusinessRules.upcomingIstDateKeys(3).last()) }
    var planReturnDate by rememberSaveable { mutableStateOf("") }
    var planStatus by rememberSaveable { mutableStateOf(AvailabilityStatus.OUT_OF_TOWN.name) }
    var planNote by rememberSaveable { mutableStateOf("") }

    val myAvailabilityPlans = remember(doctorAvailabilityPlans, activeDoctor?.id) {
        if (activeDoctor == null) emptyList()
        else doctorAvailabilityPlans.filter { it.doctorId == activeDoctor.id }
    }

    if (showExtendDialog) {
        AlertDialog(
            onDismissRequest = { showExtendDialog = false },
            title = { Text(strings.extendHours) },
            text = {
                OutlinedTextField(
                    value = extendNoteInput,
                    onValueChange = { extendNoteInput = it.take(120) },
                    label = { Text("Extended hours note (e.g. Open until 8:30 PM)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        showExtendDialog = false
                        onUpdateSessionState(clinic, ConsultationStatus.IN_PROGRESS, selectedDateKey, extendNoteInput, activeDoctor)
                    }
                ) { Text("Save") }
            },
            dismissButton = {
                TextButton(onClick = { showExtendDialog = false }) { Text("Cancel") }
            },
        )
    }

    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier.widthIn(max = 680.dp).fillMaxSize(),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            item(key = "doctor_header") {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
                ) {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (hasAdminAccess && selectableDoctors.size > 1) {
                            Text("Inspect Doctor Chamber Queue", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                            Row(
                                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                selectableDoctors.forEach { doc ->
                                    FilterChip(
                                        selected = activeDoctor?.id == doc.id,
                                        onClick = { selectedDoctorId = doc.id },
                                        label = { Text("${doc.displayCode()} ${strings.name(doc.name)}") },
                                    )
                                }
                            }
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = strings.name(activeDoctor?.name ?: clinic.doctorName),
                                    style = MaterialTheme.typography.headlineMedium,
                                )
                                Text(
                                    text = listOfNotNull(
                                        activeDoctor?.displayCode(),
                                        activeDoctor?.specialization?.takeIf { it.isNotBlank() },
                                        clinic.clinicName,
                                    ).joinToString(" • "),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            if (locationStatus.isBookable()) {
                                BlinkingInTownIndicator()
                            }
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            upcomingDates.forEach { dKey ->
                                FilterChip(
                                    selected = dKey == selectedDateKey,
                                    onClick = { onSelectDate(dKey) },
                                    label = { Text(QueueBusinessRules.formatShortDateDisplay(dKey)) },
                                )
                            }
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            SummaryBadge("Active", activeQueue.size.toString(), Modifier.weight(1f))
                            SummaryBadge("Waiting", activeQueue.count { it.queueStatusEnum() == QueueStatus.WAITING }.toString(), Modifier.weight(1f))
                            SummaryBadge("Completed", completedCount.toString(), Modifier.weight(1f))
                        }
                    }
                }
            }

            // Consultation Session Controls + Current Chamber Patient
            item(key = "doctor_chamber_controls") {
                Card(
                    modifier = Modifier.fillMaxWidth().testTag("doctor_chamber_card"),
                    colors = CardDefaults.cardColors(containerColor = StatusConsultationContainer.copy(alpha = 0.55f)),
                    border = BorderStroke(1.5.dp, StatusConsultationActive),
                ) {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text(
                            text = when (sessionStatus) {
                                 ConsultationStatus.IN_PROGRESS -> if (currentInChamber != null) {
                                     "In Chamber: ${currentInChamber.queueLabel()} — ${strings.name(currentInChamber.patientName)}"
                                 } else strings.consultationInProgressNoPatient
                                 ConsultationStatus.PAUSED -> strings.consultationPaused
                                 ConsultationStatus.FINISHED -> strings.consultationFinished
                                 ConsultationStatus.NOT_STARTED -> strings.consultationNotStarted
                            },
                            style = MaterialTheme.typography.titleLarge,
                            color = StatusConsultationActive,
                            fontWeight = FontWeight.Bold,
                        )

                        if (currentInChamber != null) {
                            Text(
                                text = "${currentInChamber.villageOrTown} • ${currentInChamber.mobileNumber} • ${currentInChamber.bookingRef}",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Button(
                                    onClick = { onCompleteConsultation(clinic, currentInChamber, activeDoctor) },
                                    enabled = !isBusy,
                                    modifier = Modifier.weight(1f).heightIn(min = 50.dp).testTag("complete_consultation_button"),
                                ) {
                                    Icon(Icons.Filled.CheckCircle, contentDescription = null)
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(strings.completeConsultation)
                                }
                                OutlinedButton(
                                    onClick = { onMarkAbsent(clinic, currentInChamber, activeDoctor) },
                                    enabled = !isBusy,
                                    modifier = Modifier.weight(1f).heightIn(min = 50.dp),
                                ) {
                                    Icon(Icons.Filled.PersonOff, contentDescription = null)
                                    Spacer(modifier = Modifier.width(4.dp))
                                    Text(strings.markAbsent)
                                }
                            }
                        }

                        if (nextEligible != null) {
                            Card(
                                modifier = Modifier.fillMaxWidth().testTag("next_patient_handover_card"),
                                colors = CardDefaults.cardColors(
                                    containerColor = MaterialTheme.colorScheme.surface.copy(alpha = 0.92f),
                                ),
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                            ) {
                                Column(
                                    modifier = Modifier.fillMaxWidth().padding(12.dp),
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Text(
                                        "NEXT PATIENT",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = MaterialTheme.colorScheme.primary,
                                        fontWeight = FontWeight.Bold,
                                    )
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            strings.name(nextEligible.patientName),
                                            style = MaterialTheme.typography.titleMedium,
                                            fontWeight = FontWeight.Bold,
                                            modifier = Modifier.weight(1f),
                                        )
                                        QueueTokenPill(queueLabel = nextEligible.queueLabel(), isActive = false)
                                    }
                                    Text("Village/Town: ${nextEligible.villageOrTown}", style = MaterialTheme.typography.bodyMedium)
                                    Text(
                                        "Mobile: ${nextEligible.mobileNumber}  •  Ref: ${nextEligible.bookingRef}",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                            Button(
                                onClick = {
                                    onStartConsultation(clinic, nextEligible, currentInChamber, activeDoctor)
                                    onNotifyNextPatients(clinic, activeDoctor, nextEligible.id, scopedAppointments)
                                },
                                enabled = !isBusy,
                                colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.primary),
                                modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp).testTag("start_next_consultation_button"),
                            ) {
                                Icon(Icons.Filled.MedicalServices, contentDescription = null)
                                Spacer(modifier = Modifier.width(8.dp))
                                Text("${strings.startNextConsultation}: ${nextEligible.queueLabel()} (${strings.name(nextEligible.patientName)})")
                            }
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            if (sessionStatus == ConsultationStatus.PAUSED) {
                                OutlinedButton(
                                    onClick = { onUpdateSessionState(clinic, ConsultationStatus.IN_PROGRESS, selectedDateKey, null, activeDoctor) },
                                    enabled = !isBusy,
                                    modifier = Modifier.testTag("resume_consultation_button"),
                                ) {
                                    Icon(Icons.Filled.PlayArrow, contentDescription = null)
                                    Spacer(modifier = Modifier.width(4.dp))
                                    Text(strings.resumeConsultation)
                                }
                            } else {
                                OutlinedButton(
                                    onClick = { onUpdateSessionState(clinic, ConsultationStatus.PAUSED, selectedDateKey, null, activeDoctor) },
                                    enabled = !isBusy,
                                    modifier = Modifier.testTag("pause_consultation_button"),
                                ) {
                                    Icon(Icons.Filled.Pause, contentDescription = null)
                                    Spacer(modifier = Modifier.width(4.dp))
                                    Text(strings.pauseConsultation)
                                }
                            }
                            OutlinedButton(onClick = { showExtendDialog = true }, enabled = !isBusy) {
                                Icon(Icons.Filled.MoreTime, contentDescription = null)
                                Spacer(modifier = Modifier.width(4.dp))
                                Text(strings.extendHours)
                            }
                            OutlinedButton(
                                onClick = { onUpdateSessionState(clinic, ConsultationStatus.FINISHED, selectedDateKey, null, activeDoctor) },
                                enabled = !isBusy,
                            ) {
                                Icon(Icons.Filled.StopCircle, contentDescription = null)
                                Spacer(modifier = Modifier.width(4.dp))
                                Text(strings.finishSession)
                            }
                        }
                    }
                }
            }

            // Active Queue List
            item(key = "active_queue_heading") {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "${strings.activeQueueTitle} (${activeQueue.size})",
                        style = MaterialTheme.typography.titleLarge,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        text = "$completedCount completed in register",
                        style = MaterialTheme.typography.labelMedium,
                        color = StatusInTownDarkGreen,
                    )
                }
            }

            if (activeQueue.isEmpty()) {
                item(key = "active_queue_empty") {
                    Card(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = strings.noActivePatients,
                            style = MaterialTheme.typography.bodyLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(18.dp),
                        )
                    }
                }
            } else {
                items(activeQueue, key = { it.id }) { appt ->
                    val waitPos = waitingList.indexOfFirst { it.id == appt.id }
                    DoctorQueuePatientCard(
                        appointment = appt,
                        isBusy = isBusy,
                        strings = strings,
                        waitPosition = waitPos,
                        onStart = {
                            onStartConsultation(clinic, appt, currentInChamber, activeDoctor)
                            onNotifyNextPatients(clinic, activeDoctor, appt.id, scopedAppointments)
                        },
                        onComplete = { onCompleteConsultation(clinic, appt, activeDoctor) },
                        onMarkAbsent = { onMarkAbsent(clinic, appt, activeDoctor) },
                        onMarkReturned = { onMarkAbsentReturned(clinic, appt) },
                        onToggleEmergency = { onToggleEmergency(clinic, appt) },
                        onSendVoiceAlert = { onSendManualVoiceAlert(clinic, appt, activeDoctor) },
                    )
                }
            }

            // Today's Doctor Status Control
            item(key = "doctor_location_control") {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                ) {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("Today's Live Doctor Status", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        Row(
                            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            listOf(
                                DoctorLocationStatus.IN_CLINIC,
                                DoctorLocationStatus.AVAILABLE_FOR_BOOKINGS,
                                DoctorLocationStatus.OUT_OF_TOWN,
                                DoctorLocationStatus.UNAVAILABLE,
                                DoctorLocationStatus.ON_LEAVE,
                                DoctorLocationStatus.TEMPORARILY_UNAVAILABLE,
                            ).forEach { loc ->
                                FilterChip(
                                    selected = locationStatus == loc,
                                    onClick = { onUpdateDoctorLocation(clinic, loc, activeDoctor) },
                                    label = { Text(strings.locationLabel(loc)) },
                                    enabled = !isBusy,
                                    modifier = Modifier.testTag("doctor_loc_${loc.name.lowercase()}"),
                                )
                            }
                        }
                    }
                }
            }

            // Per-Doctor Future Availability Planner
            if (activeDoctor != null) {
                item(key = "future_availability_planner") {
                    Card(
                        modifier = Modifier.fillMaxWidth().testTag("future_availability_card"),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
                    ) {
                        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Icon(Icons.Filled.CalendarMonth, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                                Text("${strings.futureAvailabilityTitle} (${strings.name(activeDoctor.name)})", style = MaterialTheme.typography.titleLarge)
                            }
                            Text(
                                "Date-specific schedules apply only to the chosen date range and never overwrite today's live status.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )

                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                OutlinedTextField(
                                    value = planStartDate,
                                    onValueChange = { planStartDate = it.trim().take(10) },
                                    label = { Text(strings.startDateLabel) },
                                    singleLine = true,
                                    modifier = Modifier.weight(1f).testTag("avail_start_date_input"),
                                )
                                OutlinedTextField(
                                    value = planEndDate,
                                    onValueChange = { planEndDate = it.trim().take(10) },
                                    label = { Text(strings.endDateLabel) },
                                    singleLine = true,
                                    modifier = Modifier.weight(1f).testTag("avail_end_date_input"),
                                )
                            }

                            OutlinedTextField(
                                value = planReturnDate,
                                onValueChange = { planReturnDate = it.trim().take(10) },
                                label = { Text(strings.returnDateLabel) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth().testTag("avail_return_date_input"),
                            )

                            Row(
                                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                listOf(
                                    AvailabilityStatus.AVAILABLE_FOR_BOOKINGS,
                                    AvailabilityStatus.IN_CLINIC,
                                    AvailabilityStatus.OUT_OF_TOWN,
                                    AvailabilityStatus.UNAVAILABLE,
                                    AvailabilityStatus.ON_LEAVE,
                                    AvailabilityStatus.TEMPORARILY_UNAVAILABLE,
                                    AvailabilityStatus.HOSPITAL_CLOSED,
                                ).forEach { st ->
                                    FilterChip(
                                        selected = planStatus == st.name,
                                        onClick = { planStatus = st.name },
                                        label = { Text(strings.availabilityLabel(st)) },
                                    )
                                }
                            }

                            OutlinedTextField(
                                value = planNote,
                                onValueChange = { planNote = it.take(200) },
                                label = { Text("Note for patients (optional)") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth(),
                            )

                            Button(
                                onClick = {
                                    onSaveDoctorAvailabilityPlan(
                                        clinic,
                                        activeDoctor,
                                        planStartDate,
                                        planEndDate,
                                        AvailabilityStatus.safeParse(planStatus),
                                        planReturnDate,
                                        planNote,
                                    )
                                },
                                enabled = !isBusy,
                                modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp).testTag("save_availability_plan_button"),
                            ) {
                                Text(strings.saveAvailabilityPlan)
                            }

                            if (myAvailabilityPlans.isNotEmpty()) {
                                HorizontalDivider()
                                Text("Saved Schedule Plans (${myAvailabilityPlans.size})", style = MaterialTheme.typography.titleSmall)
                                myAvailabilityPlans.forEach { plan ->
                                    Surface(
                                        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f),
                                        shape = RoundedCornerShape(10.dp),
                                        modifier = Modifier.fillMaxWidth(),
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(12.dp),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Column(modifier = Modifier.weight(1f)) {
                                                Text(
                                                    text = "${plan.dateKey} — ${strings.availabilityLabel(plan.statusEnum())}",
                                                    style = MaterialTheme.typography.titleSmall,
                                                    fontWeight = FontWeight.Bold,
                                                )
                                                if (plan.returnDate.isNotBlank()) {
                                                    Text(
                                                        text = "Return: ${plan.returnDate}",
                                                        style = MaterialTheme.typography.bodySmall,
                                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                    )
                                                }
                                                if (plan.note.isNotBlank()) {
                                                    Text(plan.note, style = MaterialTheme.typography.bodySmall)
                                                }
                                            }
                                            TextButton(
                                                onClick = { onResetDoctorAvailabilityPlan(clinic, activeDoctor, listOf(plan.dateKey)) },
                                                enabled = !isBusy,
                                            ) {
                                                Text("Reset", color = StatusUnavailableRed)
                                            }
                                        }
                                    }
                                }

                                OutlinedButton(
                                    onClick = {
                                        onResetDoctorAvailabilityPlan(clinic, activeDoctor, myAvailabilityPlans.map { it.dateKey })
                                    },
                                    enabled = !isBusy,
                                    colors = ButtonDefaults.outlinedButtonColors(contentColor = StatusUnavailableRed),
                                    border = BorderStroke(1.dp, StatusUnavailableRed),
                                    modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp).testTag("reset_availability_plan_button"),
                                ) {
                                    Icon(Icons.Filled.DeleteSweep, contentDescription = null)
                                    Spacer(modifier = Modifier.width(8.dp))
                                    Text(strings.resetAvailabilityPlan)
                                }
                            }
                        }
                    }
                }
            }

            item { Spacer(modifier = Modifier.heightIn(min = 16.dp)) }
        }
    }
}

@Composable
private fun SummaryBadge(label: String, value: String, modifier: Modifier = Modifier) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceVariant,
        shape = RoundedCornerShape(12.dp),
        modifier = modifier,
    ) {
        Column(
            modifier = Modifier.padding(vertical = 8.dp, horizontal = 10.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(value, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
            Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun DoctorQueuePatientCard(
    appointment: Appointment,
    isBusy: Boolean,
    strings: LocalizedStrings,
    waitPosition: Int = -1,
    onStart: () -> Unit,
    onComplete: () -> Unit,
    onMarkAbsent: () -> Unit,
    onMarkReturned: () -> Unit,
    onToggleEmergency: () -> Unit,
    onSendVoiceAlert: () -> Unit = {},
) {
    val status = appointment.queueStatusEnum()
    val isInChamber = status == QueueStatus.IN_CONSULTATION
    Card(
        modifier = Modifier.fillMaxWidth().testTag("doctor_queue_card_${appointment.id}"),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = when {
            isInChamber -> BorderStroke(2.dp, StatusConsultationActive)
            appointment.emergencyPriority -> BorderStroke(2.dp, StatusUnavailableRed)
            else -> null
        },
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    QueueTokenPill(queueLabel = appointment.queueLabel(), isActive = isInChamber)
                    if (waitPosition == 0 && status == QueueStatus.WAITING) {
                        Surface(color = MaterialTheme.colorScheme.primaryContainer, shape = RoundedCornerShape(8.dp)) {
                            Text(
                                text = "Next (1st in line)",
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.onPrimaryContainer,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                            )
                        }
                    } else if (waitPosition == 1 && status == QueueStatus.WAITING) {
                        Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = RoundedCornerShape(8.dp)) {
                            Text(
                                text = "2nd in line",
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.onSecondaryContainer,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                            )
                        }
                    }
                    if (appointment.emergencyPriority) {
                        Surface(color = StatusUnavailableContainer, shape = RoundedCornerShape(8.dp)) {
                            Text(
                                text = strings.emergencyBadge,
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = StatusUnavailableRed,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                            )
                        }
                    }
                    if (appointment.absentReturnPriority) {
                        Surface(color = StatusWarningContainer, shape = RoundedCornerShape(8.dp)) {
                            Text(
                                text = "RETURNED",
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = StatusWarningAmber,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                            )
                        }
                    }
                }
                QueueStatusChip(status = status, strings = strings)
            }

            Text(
                text = "${strings.name(appointment.patientName)} (${appointment.bookingSource})",
                style = MaterialTheme.typography.titleMedium,
            )
            Text(
                text = "${appointment.villageOrTown} • ${appointment.mobileNumber} • ${appointment.bookingRef}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                PaymentStatusChip(status = appointment.paymentStatusEnum(), strings = strings)
                if (appointment.lastVoiceAlertAt != null) {
                    Surface(
                        color = MaterialTheme.colorScheme.tertiaryContainer.copy(alpha = 0.5f),
                        shape = RoundedCornerShape(6.dp)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                        ) {
                            Icon(Icons.Filled.VolumeUp, contentDescription = null, tint = MaterialTheme.colorScheme.tertiary, modifier = Modifier.size(12.dp))
                            Text("🔊 Alerted: ನಿಮ್ಮ ಸರದಿ...", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onTertiaryContainer)
                        }
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                when (status) {
                    QueueStatus.IN_CONSULTATION -> {
                        Button(onClick = onComplete, enabled = !isBusy) {
                            Icon(Icons.Filled.CheckCircle, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(strings.completeConsultation)
                        }
                    }
                    QueueStatus.WAITING -> {
                        Button(onClick = onStart, enabled = !isBusy) {
                            Icon(Icons.Filled.PlayArrow, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(4.dp))
                            Text("Call In")
                        }
                        OutlinedButton(onClick = onSendVoiceAlert, enabled = !isBusy) {
                            Icon(Icons.Filled.VolumeUp, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(4.dp))
                            Text("Voice Alert")
                        }
                        OutlinedButton(onClick = onMarkAbsent, enabled = !isBusy) {
                            Text(strings.markAbsent)
                        }
                        OutlinedButton(onClick = onToggleEmergency, enabled = !isBusy) {
                            Icon(Icons.Filled.PriorityHigh, contentDescription = null, modifier = Modifier.size(16.dp))
                            Text(if (appointment.emergencyPriority) "Clear Emergency" else "Emergency")
                        }
                    }
                    QueueStatus.ABSENT -> {
                        Button(onClick = onMarkReturned, enabled = !isBusy) {
                            Icon(Icons.Filled.Replay, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(strings.markReturned)
                        }
                    }
                    else -> Unit
                }
            }
        }
    }
}
