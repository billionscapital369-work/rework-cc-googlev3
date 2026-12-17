package com.example.ui.admin

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.DeleteSweep
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.domain.AvailabilityStatus
import com.example.domain.Clinic
import com.example.domain.DoctorAvailabilityPlan
import com.example.domain.DoctorLocationStatus
import com.example.domain.DoctorProfile
import com.example.domain.QueueBusinessRules
import com.example.domain.ReceptionistProfile
import com.example.localization.LocalizedStrings
import com.example.ui.theme.StatusInTownContainer
import com.example.ui.theme.StatusInTownDarkGreen
import com.example.ui.theme.StatusUnavailableRed
import com.example.ui.theme.TokenMonoFontFamily

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AdminDoctorStatusSectionCard(
    selectedClinic: Clinic,
    doctors: List<DoctorProfile>,
    doctorAvailabilityPlans: List<DoctorAvailabilityPlan>,
    canEditSelected: Boolean,
    isBusy: Boolean,
    strings: LocalizedStrings,
    onUpdateDoctorLocation: (Clinic, DoctorLocationStatus, DoctorProfile) -> Unit,
    onSaveDoctorAvailabilityPlan: (Clinic, DoctorProfile, String, String, AvailabilityStatus, String, String) -> Unit,
    onResetDoctorAvailabilityPlan: (Clinic, DoctorProfile, List<String>) -> Unit,
) {
    var statusSelectedDoctorId by rememberSaveable(selectedClinic.id) { mutableStateOf("") }
    var statusDropdownExpanded by remember { mutableStateOf(false) }
    var planStartDate by rememberSaveable { mutableStateOf(QueueBusinessRules.upcomingIstDateKeys(2).last()) }
    var planEndDate by rememberSaveable { mutableStateOf(QueueBusinessRules.upcomingIstDateKeys(2).last()) }
    var planReturnDate by rememberSaveable { mutableStateOf("") }
    var planStatus by rememberSaveable { mutableStateOf(AvailabilityStatus.OUT_OF_TOWN.name) }
    var planNote by rememberSaveable { mutableStateOf("") }

    val nonRemovedDoctors = remember(doctors) { doctors.filter { !it.isRemoved } }
    val selectedStatusDoctor = remember(nonRemovedDoctors, statusSelectedDoctorId) {
        nonRemovedDoctors.firstOrNull { it.id == statusSelectedDoctorId } ?: nonRemovedDoctors.firstOrNull()
    }

    Card(
        modifier = Modifier.fillMaxWidth().testTag("admin_doctor_status_card"),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Doctor Status & Future Availability", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            Text(
                "Select a doctor to update Today's Live Status or schedule Date-Specific / Range availability. Future plans never overwrite today's status.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            if (nonRemovedDoctors.isEmpty()) {
                Text("Add a doctor in the Doctors tab first.")
            } else {
                ExposedDropdownMenuBox(
                    expanded = statusDropdownExpanded,
                    onExpandedChange = { statusDropdownExpanded = !statusDropdownExpanded },
                ) {
                    OutlinedTextField(
                        value = selectedStatusDoctor?.let { "${it.displayCode()} — ${it.name}" }.orEmpty(),
                        onValueChange = {},
                        readOnly = true,
                        label = { Text("Select Doctor") },
                        trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = statusDropdownExpanded) },
                        modifier = Modifier.menuAnchor().fillMaxWidth().testTag("doctor_status_dropdown"),
                    )
                    ExposedDropdownMenu(
                        expanded = statusDropdownExpanded,
                        onDismissRequest = { statusDropdownExpanded = false },
                    ) {
                        nonRemovedDoctors.forEach { doc ->
                            DropdownMenuItem(
                                text = { Text("${doc.displayCode()} — ${doc.name}" + if (!doc.active) " (Inactive)" else "") },
                                onClick = {
                                    statusSelectedDoctorId = doc.id
                                    statusDropdownExpanded = false
                                },
                            )
                        }
                    }
                }

                selectedStatusDoctor?.let { doc ->
                    Text("Today's Live Status (${QueueBusinessRules.todayIstDateKey()})", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    Row(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf(
                            DoctorLocationStatus.IN_CLINIC,
                            DoctorLocationStatus.AVAILABLE_FOR_BOOKINGS,
                            DoctorLocationStatus.OUT_OF_TOWN,
                            DoctorLocationStatus.UNAVAILABLE,
                            DoctorLocationStatus.ON_LEAVE,
                            DoctorLocationStatus.TEMPORARILY_UNAVAILABLE,
                        ).forEach { loc ->
                            FilterChip(
                                selected = doc.locationEnum() == loc,
                                onClick = { onUpdateDoctorLocation(selectedClinic, loc, doc) },
                                label = { Text(strings.locationLabel(loc)) },
                                enabled = canEditSelected && !isBusy,
                            )
                        }
                    }

                    HorizontalDivider()
                    Text("Future Date / Range Availability for ${doc.name}", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        OutlinedTextField(value = planStartDate, onValueChange = { planStartDate = it.trim().take(10) }, label = { Text(strings.startDateLabel) }, singleLine = true, modifier = Modifier.weight(1f))
                        OutlinedTextField(value = planEndDate, onValueChange = { planEndDate = it.trim().take(10) }, label = { Text(strings.endDateLabel) }, singleLine = true, modifier = Modifier.weight(1f))
                    }
                    OutlinedTextField(value = planReturnDate, onValueChange = { planReturnDate = it.trim().take(10) }, label = { Text(strings.returnDateLabel) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Row(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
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
                    OutlinedTextField(value = planNote, onValueChange = { planNote = it.take(200) }, label = { Text("Patient notice (optional)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Button(
                        onClick = {
                            onSaveDoctorAvailabilityPlan(
                                selectedClinic,
                                doc,
                                planStartDate,
                                planEndDate,
                                AvailabilityStatus.safeParse(planStatus),
                                planReturnDate,
                                planNote,
                            )
                        },
                        enabled = canEditSelected && !isBusy,
                        modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp),
                    ) { Text(strings.saveAvailabilityPlan) }

                    val docPlans = doctorAvailabilityPlans.filter { it.doctorId == doc.id }
                    if (docPlans.isNotEmpty()) {
                        HorizontalDivider()
                        Text("Saved Plans for ${doc.name} (${docPlans.size})", style = MaterialTheme.typography.titleSmall)
                        docPlans.forEach { plan ->
                            Surface(color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f), shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                                Row(modifier = Modifier.padding(12.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text("${plan.dateKey} — ${strings.availabilityLabel(plan.statusEnum())}", fontWeight = FontWeight.Bold)
                                        if (plan.returnDate.isNotBlank()) Text("Return: ${plan.returnDate}", style = MaterialTheme.typography.bodySmall)
                                        if (plan.note.isNotBlank()) Text(plan.note, style = MaterialTheme.typography.bodySmall)
                                    }
                                    TextButton(onClick = { onResetDoctorAvailabilityPlan(selectedClinic, doc, listOf(plan.dateKey)) }, enabled = canEditSelected && !isBusy) {
                                        Text("Reset", color = StatusUnavailableRed)
                                    }
                                }
                            }
                        }
                        OutlinedButton(
                            onClick = { onResetDoctorAvailabilityPlan(selectedClinic, doc, docPlans.map { it.dateKey }) },
                            enabled = canEditSelected && !isBusy,
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = StatusUnavailableRed),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Icon(Icons.Filled.DeleteSweep, contentDescription = null)
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("Clear All Future Overrides for ${doc.name}")
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun AdminReceptionistsSectionCard(
    selectedClinic: Clinic,
    receptionists: List<ReceptionistProfile>,
    canEditSelected: Boolean,
    isBusy: Boolean,
    onSaveReceptionist: (ReceptionistProfile) -> Unit,
    onSetReceptionistActive: (String, Boolean) -> Unit,
    onSyncUidOverrides: (extraDoctors: List<String>, extraReceptionists: List<String>) -> Unit,
) {
    var editingReceptionistId by rememberSaveable(selectedClinic.id) { mutableStateOf("") }
    var recNameInput by rememberSaveable(selectedClinic.id) { mutableStateOf("") }
    var recEmailInput by rememberSaveable(selectedClinic.id) { mutableStateOf("") }
    var recUidInput by rememberSaveable(selectedClinic.id) { mutableStateOf("") }
    var recPhoneInput by rememberSaveable(selectedClinic.id) { mutableStateOf("") }
    var extraDoctorsText by rememberSaveable(selectedClinic.id) {
        mutableStateOf(selectedClinic.doctorUids.filter { it != selectedClinic.ownerUid }.joinToString(", "))
    }
    var extraReceptionText by rememberSaveable(selectedClinic.id) {
        mutableStateOf(selectedClinic.receptionistUids.filter { it != selectedClinic.ownerUid }.joinToString(", "))
    }

    Card(
        modifier = Modifier.fillMaxWidth().testTag("admin_receptionists_card"),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Receptionists & Desk Access", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            Text(
                "Add reception desk accounts with their Google Email and Firebase UID so they can manage bookings, walk-ins, collections, and PDF reports.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            if (receptionists.isEmpty()) {
                Text("No receptionists registered yet.", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            receptionists.forEach { rec ->
                Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f))) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                Surface(color = StatusInTownContainer, shape = RoundedCornerShape(6.dp)) {
                                    Text(
                                        rec.displayCode(),
                                        style = MaterialTheme.typography.labelSmall.copy(fontFamily = TokenMonoFontFamily),
                                        color = StatusInTownDarkGreen,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                    )
                                }
                                Text(
                                    rec.name,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.weight(1f),
                                )
                            }
                            if (rec.email.isNotBlank()) Text(rec.email, style = MaterialTheme.typography.bodySmall)
                            if (rec.contactNumber.isNotBlank()) Text(rec.contactNumber, style = MaterialTheme.typography.bodySmall)
                            Text(
                                if (rec.uid.isNotBlank()) "UID linked" else "UID missing — add UID for Reception Desk login",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            TextButton(onClick = {
                                editingReceptionistId = rec.id
                                recNameInput = rec.name
                                recEmailInput = rec.email
                                recUidInput = rec.uid
                                recPhoneInput = rec.contactNumber
                            }) { Text("Edit") }
                        }
                        Switch(checked = rec.active, onCheckedChange = { onSetReceptionistActive(rec.id, it) }, enabled = canEditSelected && !isBusy)
                    }
                }
            }

            HorizontalDivider()
            val nextRecCode = remember(receptionists, editingReceptionistId) {
                receptionists.firstOrNull { it.id == editingReceptionistId }?.displayCode()
                    ?: QueueBusinessRules.generateNextReceptionistId(receptionists)
            }
            Text(text = if (editingReceptionistId.isBlank()) "Add Receptionist ($nextRecCode)" else "Edit Receptionist ($nextRecCode)", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            OutlinedTextField(value = recNameInput, onValueChange = { recNameInput = it.take(80) }, label = { Text("Receptionist Name *") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(value = recEmailInput, onValueChange = { recEmailInput = it.trim().take(120) }, label = { Text("Google Email") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(value = recUidInput, onValueChange = { recUidInput = it.trim().take(128) }, label = { Text("Firebase UID") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(value = recPhoneInput, onValueChange = { recPhoneInput = it.take(20) }, label = { Text("Contact Phone") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    enabled = canEditSelected && !isBusy && recNameInput.trim().length >= 2,
                    onClick = {
                        val existing = receptionists.firstOrNull { it.id == editingReceptionistId }
                        onSaveReceptionist(
                            ReceptionistProfile(
                                id = editingReceptionistId,
                                clinicId = selectedClinic.id,
                                receptionistId = existing?.receptionistId?.ifBlank { existing.id } ?: "",
                                uid = recUidInput.trim(),
                                name = recNameInput.trim(),
                                email = recEmailInput.trim(),
                                contactNumber = recPhoneInput.trim(),
                                active = existing?.active ?: true,
                            )
                        )
                        editingReceptionistId = ""
                        recNameInput = ""
                        recEmailInput = ""
                        recUidInput = ""
                        recPhoneInput = ""
                    },
                ) { Text(if (editingReceptionistId.isBlank()) "Add Receptionist" else "Save Receptionist") }
                if (editingReceptionistId.isNotBlank()) {
                    TextButton(onClick = {
                        editingReceptionistId = ""
                        recNameInput = ""
                        recEmailInput = ""
                        recUidInput = ""
                        recPhoneInput = ""
                    }) { Text("Cancel") }
                }
            }

            HorizontalDivider()
            Text("Manual Staff UID Overrides", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            OutlinedTextField(value = extraDoctorsText, onValueChange = { extraDoctorsText = it }, label = { Text("Extra Doctor UIDs (comma-separated)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(value = extraReceptionText, onValueChange = { extraReceptionText = it }, label = { Text("Extra Receptionist UIDs (comma-separated)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedButton(
                enabled = canEditSelected && !isBusy,
                onClick = {
                    val docs = extraDoctorsText.split(",").map { it.trim() }.filter { it.isNotEmpty() }
                    val recs = extraReceptionText.split(",").map { it.trim() }.filter { it.isNotEmpty() }
                    onSyncUidOverrides(docs, recs)
                },
            ) { Text("Sync UID Overrides") }
        }
    }
}
