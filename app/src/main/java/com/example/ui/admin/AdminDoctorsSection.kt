package com.example.ui.admin

import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.domain.Appointment
import com.example.domain.Clinic
import com.example.domain.DoctorLocationStatus
import com.example.domain.DoctorProfile
import com.example.domain.QueueBusinessRules
import com.example.ui.theme.TokenMonoFontFamily
import com.example.util.ImageEncodingHelper
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
internal fun AdminDoctorsSectionCard(
    selectedClinic: Clinic,
    doctors: List<DoctorProfile>,
    appointments: List<Appointment> = emptyList(),
    canEditSelected: Boolean,
    isBusy: Boolean,
    onSaveDoctor: (DoctorProfile) -> Unit,
    onSetDoctorActive: (String, Boolean) -> Unit,
    onRemoveDoctor: (String) -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var editingDoctorId by rememberSaveable(selectedClinic.id) { mutableStateOf("") }
    var docNameInput by rememberSaveable(selectedClinic.id) { mutableStateOf("") }
    var docDesignationInput by rememberSaveable(selectedClinic.id) { mutableStateOf("Consultant") }
    var docSpecInput by rememberSaveable(selectedClinic.id) { mutableStateOf("") }
    var docQualInput by rememberSaveable(selectedClinic.id) { mutableStateOf("") }
    var docContactInput by rememberSaveable(selectedClinic.id) { mutableStateOf("") }
    var docEmailInput by rememberSaveable(selectedClinic.id) { mutableStateOf("") }
    var docUidInput by rememberSaveable(selectedClinic.id) { mutableStateOf("") }
    var docDescInput by rememberSaveable(selectedClinic.id) { mutableStateOf("") }
    var docPhotoData by remember(selectedClinic.id) { mutableStateOf("") }
    var docDaysInput by rememberSaveable(selectedClinic.id) { mutableStateOf(setOf(1, 2, 3, 4, 5, 6)) }
    var docStartInput by rememberSaveable(selectedClinic.id) { mutableStateOf("09:00") }
    var docEndInput by rememberSaveable(selectedClinic.id) { mutableStateOf("17:00") }

    var doctorPendingRemoval by remember { mutableStateOf<DoctorProfile?>(null) }

    val doctorPhotoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) {
            scope.launch {
                ImageEncodingHelper.encodeImageUriToDataUrl(context, uri, cropToSquare = true)
                    .onSuccess { docPhotoData = it }
                    .onFailure { Toast.makeText(context, it.message ?: "Could not load doctor photo.", Toast.LENGTH_LONG).show() }
            }
        }
    }
    val docPhotoPreviewBitmap = remember(docPhotoData) { ImageEncodingHelper.decodeBase64ImageBitmap(docPhotoData) }

    fun populateDoctorForm(doctor: DoctorProfile) {
        editingDoctorId = doctor.id
        docNameInput = doctor.name
        docDesignationInput = doctor.designation.ifBlank { "Consultant" }
        docSpecInput = doctor.specialization
        docQualInput = doctor.qualification
        docContactInput = doctor.contactNumber
        docEmailInput = doctor.email
        docUidInput = doctor.uid
        docDescInput = doctor.description
        docPhotoData = doctor.photoImageData
        docDaysInput = doctor.workingDays.toSet()
        docStartInput = doctor.startTime
        docEndInput = doctor.endTime
    }

    fun resetDoctorForm() {
        editingDoctorId = ""
        docNameInput = ""
        docDesignationInput = "Consultant"
        docSpecInput = ""
        docQualInput = ""
        docContactInput = ""
        docEmailInput = ""
        docUidInput = ""
        docDescInput = ""
        docPhotoData = ""
        docDaysInput = setOf(1, 2, 3, 4, 5, 6)
        docStartInput = "09:00"
        docEndInput = "17:00"
    }

    val sortedDoctors = remember(doctors) { QueueBusinessRules.sortDoctorsWithDoctor1First(doctors) }
    val ownerDoctor = remember(sortedDoctors) { sortedDoctors.firstOrNull { it.isOwnerDoctor() } }
    val otherDoctors = remember(sortedDoctors) { sortedDoctors.filter { !it.isOwnerDoctor() && !it.isRemoved } }
    val removedDoctors = remember(sortedDoctors) { sortedDoctors.filter { it.isRemoved } }

    Card(
        modifier = Modifier.fillMaxWidth().testTag("doctor_directory_card"),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Doctor Management", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                TextButton(onClick = { resetDoctorForm() }) { Text("+ Add Doctor") }
            }
            Text(
                "Doctor No. 1 is permanently designated for the clinic owner. Additional doctors are sequentially numbered and can be safely removed with doctor numbers reused.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            // Section 1: Permanent Doctor No. 1 (Clinic Owner)
            Text(
                "Clinic Owner & Primary Doctor (Doctor No. 1)",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.primary,
            )

            if (ownerDoctor != null) {
                DoctorDirectoryRow(
                    doctor = ownerDoctor,
                    isOwnerDoctor = true,
                    canEditSelected = canEditSelected,
                    isBusy = isBusy,
                    onToggleActive = { onSetDoctorActive(ownerDoctor.id, it) },
                    onEdit = { populateDoctorForm(ownerDoctor) },
                    onRemove = null,
                )
            } else {
                Card(
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.5f)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Icon(Icons.Filled.VerifiedUser, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                            Text("Doctor No. 1 • Profile Setup", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium)
                        }
                        Text(
                            "Doctor No. 1 represents the clinic owner and primary doctor. Tap below to configure your permanent Doctor No. 1 profile.",
                            style = MaterialTheme.typography.bodySmall,
                        )
                        Button(
                            onClick = {
                                editingDoctorId = "DR001"
                                docNameInput = selectedClinic.doctorName.ifBlank { "Dr. " }
                                docDesignationInput = "Chief Consultant"
                                docSpecInput = selectedClinic.doctorSpecialization
                                docQualInput = ""
                                docContactInput = selectedClinic.contactNumber
                                docEmailInput = selectedClinic.email
                                docUidInput = selectedClinic.ownerUid
                                docDescInput = ""
                                docPhotoData = ""
                                docDaysInput = selectedClinic.workingDays.toSet().ifEmpty { setOf(1, 2, 3, 4, 5, 6) }
                                docStartInput = "09:00"
                                docEndInput = "17:00"
                            },
                            enabled = canEditSelected && !isBusy,
                        ) {
                            Text("Add / Edit Doctor Profile (Doctor No. 1)")
                        }
                    }
                }
            }

            // Section 2: Other Doctors
            HorizontalDivider()
            Text(
                "Other Clinic Doctors (${otherDoctors.size})",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
            )

            if (otherDoctors.isEmpty()) {
                Text(
                    "No additional doctors added yet. Tap \"+ Add Doctor\" below to add more doctors.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                otherDoctors.forEach { doctor ->
                    DoctorDirectoryRow(
                        doctor = doctor,
                        isOwnerDoctor = false,
                        canEditSelected = canEditSelected,
                        isBusy = isBusy,
                        onToggleActive = { onSetDoctorActive(doctor.id, it) },
                        onEdit = { populateDoctorForm(doctor) },
                        onRemove = { doctorPendingRemoval = doctor },
                    )
                }
            }

            if (removedDoctors.isNotEmpty()) {
                HorizontalDivider()
                Text(
                    "Removed Doctors Archive (${removedDoctors.size})",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    "Historical appointments, daily registers, and billing records for these doctors are permanently preserved in the clinic database.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                removedDoctors.forEach { doc ->
                    Card(
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column {
                                Text(
                                    "${doc.name} (Held ${doc.displayCode()})",
                                    fontWeight = FontWeight.Bold,
                                    style = MaterialTheme.typography.bodyMedium
                                )
                                Text(
                                    "${doc.specialization} • Removed",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                            Surface(color = MaterialTheme.colorScheme.surfaceVariant, shape = RoundedCornerShape(6.dp)) {
                                Text(
                                    "Archived",
                                    style = MaterialTheme.typography.labelSmall,
                                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                                )
                            }
                        }
                    }
                }
            }

            HorizontalDivider()
            val nextDocCode = remember(doctors, editingDoctorId) {
                if (editingDoctorId.isNotBlank()) {
                    doctors.firstOrNull { it.id == editingDoctorId }?.displayCode() ?: editingDoctorId
                } else {
                    QueueBusinessRules.generateNextDoctorId(doctors)
                }
            }
            val isEditingDoctor1 = editingDoctorId == "DR001" || doctors.firstOrNull { it.id == editingDoctorId }?.isOwnerDoctor() == true

            Text(
                text = when {
                    isEditingDoctor1 -> "Add / Edit Doctor Profile (Doctor No. 1 • DR001)"
                    editingDoctorId.isNotBlank() -> "Edit Doctor Profile ($nextDocCode)"
                    else -> "Add New Doctor ($nextDocCode • Lowest Available Number)"
                },
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
            )

            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Box(
                    modifier = Modifier.size(56.dp).clip(CircleShape).background(MaterialTheme.colorScheme.surfaceVariant),
                    contentAlignment = Alignment.Center,
                ) {
                    if (docPhotoPreviewBitmap != null) {
                        Image(bitmap = docPhotoPreviewBitmap.asImageBitmap(), contentDescription = "Doctor photo preview", contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                    } else {
                        Icon(Icons.Filled.Person, contentDescription = null)
                    }
                }
                OutlinedButton(
                    onClick = { doctorPhotoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                    enabled = canEditSelected && !isBusy,
                ) { Text(if (docPhotoData.isBlank()) "Upload Photo" else "Change Photo") }
                if (docPhotoData.isNotBlank()) {
                    TextButton(onClick = { docPhotoData = "" }) { Text("Remove Photo") }
                }
            }

            OutlinedTextField(value = docNameInput, onValueChange = { docNameInput = it.take(80) }, label = { Text("Doctor Full Name *") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(value = docDesignationInput, onValueChange = { docDesignationInput = it.take(80) }, label = { Text("Designation") }, singleLine = true, modifier = Modifier.weight(1f))
                OutlinedTextField(value = docQualInput, onValueChange = { docQualInput = it.take(80) }, label = { Text("Qualification (e.g. MBBS, MD)") }, singleLine = true, modifier = Modifier.weight(1f))
            }
            OutlinedTextField(value = docSpecInput, onValueChange = { docSpecInput = it.take(80) }, label = { Text("Speciality *") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(value = docContactInput, onValueChange = { docContactInput = it.take(20) }, label = { Text("Contact Phone") }, singleLine = true, modifier = Modifier.weight(1f))
                OutlinedTextField(value = docEmailInput, onValueChange = { docEmailInput = it.trim().take(120) }, label = { Text("Doctor Google Email") }, singleLine = true, modifier = Modifier.weight(1f))
            }
            OutlinedTextField(value = docUidInput, onValueChange = { docUidInput = it.trim().take(128) }, label = { Text("Doctor Account UID (for individual dashboard access)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(value = docDescInput, onValueChange = { docDescInput = it.take(300) }, label = { Text("Patient-facing Description (optional)") }, minLines = 2, modifier = Modifier.fillMaxWidth())

            Text("Working days", style = MaterialTheme.typography.labelLarge)
            Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf("S", "M", "T", "W", "T", "F", "S").forEachIndexed { day, label ->
                    FilterChip(
                        selected = day in docDaysInput,
                        onClick = { docDaysInput = if (day in docDaysInput) docDaysInput - day else docDaysInput + day },
                        label = { Text(label) },
                        enabled = canEditSelected && !isBusy,
                    )
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(value = docStartInput, onValueChange = { docStartInput = it.take(5) }, label = { Text("Start (HH:mm)") }, singleLine = true, modifier = Modifier.weight(1f))
                OutlinedTextField(value = docEndInput, onValueChange = { docEndInput = it.take(5) }, label = { Text("End (HH:mm)") }, singleLine = true, modifier = Modifier.weight(1f))
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    enabled = canEditSelected && !isBusy && docNameInput.trim().length >= 2 && docSpecInput.trim().length >= 2 && docDaysInput.isNotEmpty(),
                    onClick = {
                        val existing = doctors.firstOrNull { it.id == editingDoctorId }
                        val isDoc1 = isEditingDoctor1 || editingDoctorId == "DR001"
                        val assignedDoctorId = when {
                            isDoc1 -> "DR001"
                            existing != null -> existing.doctorId.ifBlank { existing.id }
                            else -> nextDocCode
                        }
                        onSaveDoctor(
                            DoctorProfile(
                                id = if (isDoc1) "DR001" else editingDoctorId.ifBlank { assignedDoctorId },
                                clinicId = selectedClinic.id,
                                doctorId = assignedDoctorId,
                                uid = docUidInput.trim(),
                                email = docEmailInput.trim(),
                                name = docNameInput.trim(),
                                designation = docDesignationInput.trim(),
                                specialization = docSpecInput.trim(),
                                qualification = docQualInput.trim(),
                                contactNumber = docContactInput.trim(),
                                photoImageData = docPhotoData,
                                description = docDescInput.trim(),
                                active = existing?.active ?: true,
                                workingDays = docDaysInput.sorted(),
                                startTime = docStartInput,
                                endTime = docEndInput,
                                currentLocationStatus = existing?.currentLocationStatus ?: DoctorLocationStatus.IN_CLINIC.name,
                                consultationStatus = existing?.consultationStatus ?: "NOT_STARTED",
                                activeOperatingDate = existing?.activeOperatingDate.orEmpty(),
                                currentQueueNumber = existing?.currentQueueNumber ?: 0L,
                                currentAppointmentId = existing?.currentAppointmentId.orEmpty(),
                                extendedHoursNote = existing?.extendedHoursNote.orEmpty(),
                            )
                        )
                        resetDoctorForm()
                    },
                ) { Text(if (editingDoctorId.isBlank()) "Add Doctor" else "Save Changes") }
                if (editingDoctorId.isNotBlank()) {
                    TextButton(onClick = { resetDoctorForm() }) { Text("Cancel Edit") }
                }
            }
        }
    }

    // Removal confirmation or active-appointments warning dialog
    doctorPendingRemoval?.let { docToRemove ->
        val activeQueueCount = appointments.count {
            it.doctorId == docToRemove.id && it.queueStatusEnum().name in setOf("WAITING", "IN_CONSULTATION")
        }
        if (activeQueueCount > 0) {
            AlertDialog(
                onDismissRequest = { doctorPendingRemoval = null },
                title = { Text("Active Appointments in Queue") },
                text = {
                    Text(
                        "Dr. ${docToRemove.name} (${docToRemove.displayCode()}) currently has $activeQueueCount active patient appointment(s) in queue (Waiting / In Consultation).\n\nPlease reassign their appointments to another doctor or conclude them before removing this doctor.",
                    )
                },
                confirmButton = {
                    Button(onClick = { doctorPendingRemoval = null }) {
                        Text("OK")
                    }
                },
            )
        } else {
            AlertDialog(
                onDismissRequest = { doctorPendingRemoval = null },
                title = { Text("Remove ${docToRemove.displayDoctorNumberLabel()}?") },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Are you sure you want to remove Dr. ${docToRemove.name} (${docToRemove.displayCode()})?")
                        Text(
                            "• Doctor number (${docToRemove.displayCode()}) will be made available for reuse for the next added doctor.\n• Past patient records, daily registers, and historical appointments will remain completely safe in the clinic database.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                },
                confirmButton = {
                    Button(
                        onClick = {
                            val idToDelete = docToRemove.id
                            doctorPendingRemoval = null
                            onRemoveDoctor(idToDelete)
                        },
                        colors = ButtonDefaults.buttonColors(
                            containerColor = MaterialTheme.colorScheme.error,
                            contentColor = MaterialTheme.colorScheme.onError,
                        ),
                    ) {
                        Text("Remove Doctor")
                    }
                },
                dismissButton = {
                    TextButton(onClick = { doctorPendingRemoval = null }) {
                        Text("Cancel")
                    }
                },
            )
        }
    }
}

@Composable
private fun DoctorDirectoryRow(
    doctor: DoctorProfile,
    isOwnerDoctor: Boolean,
    canEditSelected: Boolean,
    isBusy: Boolean,
    onToggleActive: (Boolean) -> Unit,
    onEdit: () -> Unit,
    onRemove: (() -> Unit)? = null,
) {
    val thumb = remember(doctor.photoImageData) { ImageEncodingHelper.decodeBase64ImageBitmap(doctor.photoImageData) }
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(
            containerColor = if (isOwnerDoctor) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f)
            else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f)
        ),
        border = if (isOwnerDoctor) BorderStroke(1.5.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.6f)) else null,
        shape = RoundedCornerShape(18.dp),
        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp),
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            // Keep the switch and avatar in their own compact row. The doctor's
            // name and details get the full card width below, preventing the
            // one-character-per-line layout seen on narrow Android screens.
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Box(
                    modifier = Modifier.size(52.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primaryContainer),
                    contentAlignment = Alignment.Center,
                ) {
                    if (thumb != null) {
                        Image(bitmap = thumb.asImageBitmap(), contentDescription = doctor.name, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                    } else {
                        Icon(Icons.Filled.Person, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                    }
                }
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Surface(
                        color = if (isOwnerDoctor) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.secondary,
                        shape = RoundedCornerShape(8.dp),
                    ) {
                        Text(
                            if (isOwnerDoctor) "Doctor No. 1 • Owner" else doctor.displayDoctorNumberLabel(),
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = TokenMonoFontFamily),
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onPrimary,
                            maxLines = 1,
                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                        )
                    }
                }
                Switch(
                    checked = doctor.active,
                    onCheckedChange = onToggleActive,
                    enabled = canEditSelected && !isBusy,
                )
            }

            // Deliberately outside the avatar/switch Row: always receives the
            // complete available card width.
            Text(
                text = doctor.name,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                maxLines = 2,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                modifier = Modifier.fillMaxWidth(),
            )
            Text(
                listOfNotNull(
                    doctor.designation.takeIf { it.isNotBlank() },
                    doctor.specialization.takeIf { it.isNotBlank() },
                    doctor.qualification.takeIf { it.isNotBlank() },
                ).joinToString(" · "),
                style = MaterialTheme.typography.bodySmall,
                maxLines = 2,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                modifier = Modifier.fillMaxWidth(),
            )
            Text(
                "${doctor.startTime}–${doctor.endTime} · " +
                    doctor.workingDays.sorted().joinToString { listOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat").getOrElse(it) { "?" } } +
                    (if (doctor.uid.isNotBlank()) " · UID linked" else " · UID not linked"),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.fillMaxWidth(),
            )
            Text(
                if (isOwnerDoctor) {
                    "Permanent Doctor No. 1 • Protected from deletion and renumbering."
                } else {
                    "Deactivating pauses bookings. Removing frees Doctor number for reuse."
                },
                style = MaterialTheme.typography.labelSmall,
                color = if (isOwnerDoctor) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                fontWeight = if (isOwnerDoctor) FontWeight.Medium else FontWeight.Normal,
                modifier = Modifier.fillMaxWidth(),
            )
            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(enabled = canEditSelected && !isBusy, onClick = onEdit) {
                    Text(if (isOwnerDoctor) "Add / Edit Doctor Profile" else "Edit Profile", maxLines = 1)
                }
                if (onRemove != null) {
                    TextButton(
                        enabled = canEditSelected && !isBusy,
                        onClick = onRemove,
                        colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                    ) {
                        Text("Remove Doctor", maxLines = 1)
                    }
                }
            }
        }
    }
}

@Composable
internal fun AdminQueueMonitorCard(
    clinicId: String,
    doctors: List<DoctorProfile>,
    appointments: List<Appointment>,
    canEditSelected: Boolean,
    isBusy: Boolean,
    onRequestReassign: (Appointment) -> Unit,
) {
    var doctorQueueFilter by rememberSaveable(clinicId) { mutableStateOf("ALL") }
    var queueStatusFilter by rememberSaveable(clinicId) { mutableStateOf("ALL") }
    var todayKey by remember(clinicId) { mutableStateOf(QueueBusinessRules.todayIstDateKey()) }

    // Keep the live activity date aligned to India time even if the screen stays open at midnight.
    LaunchedEffect(clinicId) {
        while (true) {
            val current = QueueBusinessRules.todayIstDateKey()
            if (todayKey != current) todayKey = current
            delay(30_000L)
        }
    }

    Card(modifier = Modifier.fillMaxWidth().testTag("admin_today_activity_card"), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("Today's Patient Activity", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            Text("$todayKey · Live updates · Completed patients remain visible until today's activity rolls over.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                FilterChip(selected = doctorQueueFilter == "ALL", onClick = { doctorQueueFilter = "ALL" }, label = { Text("All doctors") })
                doctors.filter { it.active && !it.isRemoved }.forEach { doctor ->
                    FilterChip(selected = doctorQueueFilter == doctor.id, onClick = { doctorQueueFilter = doctor.id }, label = { Text("${doctor.displayCode()} ${doctor.name.take(12)}") })
                }
            }
            Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf("ALL", "WAITING", "IN_CONSULTATION", "COMPLETED", "ABSENT", "CANCELLED").forEach { status ->
                    FilterChip(
                        selected = queueStatusFilter == status,
                        onClick = { queueStatusFilter = status },
                        label = { Text(if (status == "ALL") "All today" else status.replace('_', ' ')) },
                    )
                }
            }
            val matchingAppointments = appointments.filter { appt ->
                appt.operatingDate == todayKey &&
                    (doctorQueueFilter == "ALL" || appt.doctorId == doctorQueueFilter) &&
                    (queueStatusFilter == "ALL" || appt.queueStatusEnum().name == queueStatusFilter)
            }
            val filtered = matchingAppointments.sortedWith(
                compareBy<Appointment> { it.doctorId }
                    .thenBy { it.queueNumber }
            )
            Text("Showing ${filtered.size} of ${matchingAppointments.size} patients for today", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (filtered.isEmpty()) Text("No patient activity recorded for today.")
            filtered.forEach { appt ->
                Row(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(appt.patientName, fontWeight = FontWeight.SemiBold)
                        val assigned = if (appt.doctorId.isBlank()) "Unassigned" else doctors.firstOrNull { it.id == appt.doctorId }?.name ?: appt.doctorName.ifBlank { "Unassigned" }
                        Text("$assigned · Today · ${appt.bookingSource.replace('_', ' ')}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Column(horizontalAlignment = Alignment.End) {
                        Text(appt.queueLabel(), fontWeight = FontWeight.Bold)
                        Text(appt.queueStatusEnum().name.replace('_', ' '), style = MaterialTheme.typography.labelSmall)
                        val reassignmentAllowed = appt.doctorId.isNotBlank() && appt.queueStatusEnum().name !in setOf("CANCELLED", "COMPLETED", "IN_CONSULTATION")
                        if (reassignmentAllowed) {
                            TextButton(enabled = canEditSelected && !isBusy, onClick = { onRequestReassign(appt) }) { Text("Reassign") }
                        }
                    }
                }
                HorizontalDivider()
            }
        }
    }
}

@Composable
internal fun AdminReassignDialog(
    target: Appointment,
    doctors: List<DoctorProfile>,
    canEditSelected: Boolean,
    isBusy: Boolean,
    onDismiss: () -> Unit,
    onConfirm: (Appointment, String, String, String) -> Unit,
) {
    var reassignmentDoctorId by remember(target.id) {
        mutableStateOf(
            doctors.firstOrNull { it.active && !it.isRemoved && it.id != target.doctorId }?.id
                ?: doctors.firstOrNull { it.active && !it.isRemoved }?.id.orEmpty()
        )
    }
    var reassignmentDate by remember(target.id) { mutableStateOf(target.operatingDate) }
    var reassignmentReason by remember(target.id) { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Reassign Appointment") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Current: ${target.doctorName.ifBlank { "Unassigned" }} · ${target.queueLabel()}")
                doctors.filter { it.active && !it.isRemoved }.forEach { doctor ->
                    FilterChip(
                        selected = reassignmentDoctorId == doctor.id,
                        onClick = { reassignmentDoctorId = doctor.id },
                        label = { Text("${doctor.name} · ${doctor.specialization}") },
                        enabled = !isBusy,
                    )
                }
                OutlinedTextField(
                    value = reassignmentDate,
                    onValueChange = { reassignmentDate = it.filter { char -> char.isDigit() || char == '-' }.take(10) },
                    label = { Text("Destination date (YYYY-MM-DD)") },
                    singleLine = true,
                    enabled = !isBusy,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = reassignmentReason,
                    onValueChange = { reassignmentReason = it.take(200) },
                    label = { Text("Reason for reassignment") },
                    minLines = 2,
                    enabled = !isBusy,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            Button(
                enabled = canEditSelected && !isBusy && reassignmentDoctorId.isNotBlank() &&
                    reassignmentDate.matches(Regex("^\\d{4}-\\d{2}-\\d{2}$")) &&
                    reassignmentReason.trim().length in 3..200,
                onClick = { onConfirm(target, reassignmentDoctorId, reassignmentDate, reassignmentReason.trim()) },
            ) { Text("Confirm Reassignment") }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !isBusy) { Text("Cancel") } },
    )
}
