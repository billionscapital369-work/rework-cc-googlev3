package com.example.ui.admin

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Campaign
import androidx.compose.material.icons.filled.EventAvailable
import androidx.compose.material.icons.filled.LocalHospital
import androidx.compose.material.icons.filled.MedicalServices
import androidx.compose.material.icons.filled.Palette
import androidx.compose.material.icons.filled.SupportAgent
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.example.domain.Appointment
import com.example.domain.AvailabilityStatus
import com.example.domain.Clinic
import com.example.domain.DoctorAvailabilityPlan
import com.example.domain.DoctorLocationStatus
import com.example.domain.DoctorProfile
import com.example.domain.PatientProfileRecord
import com.example.domain.ReceptionistProfile
import com.example.domain.VoiceAlertLogRecord
import com.example.localization.LocalizedStrings
import com.example.util.DriveBackupFileItem
import com.example.util.DriveBackupResult
import com.example.util.DriveRestoreValidation

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ClinicAdminScreen(
    selectedClinic: Clinic?,
    currentUserId: String,
    currentUserEmail: String,
    hasAdminAccess: Boolean,
    isBusy: Boolean,
    strings: LocalizedStrings,
    licenceDisplay: com.example.domain.LicenceDisplayState,
    onRefreshLicence: () -> Unit,
    doctors: List<DoctorProfile>,
    doctorAvailabilityPlans: List<DoctorAvailabilityPlan>,
    receptionists: List<ReceptionistProfile>,
    appointments: List<Appointment>,
    patientDirectory: List<PatientProfileRecord> = emptyList(),
    voiceAlertLogs: List<VoiceAlertLogRecord> = emptyList(),
    onCreateClinic: (
        clinicName: String,
        townOrCity: String,
        doctorName: String,
        specialization: String,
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
        doctorDesignation: String,
        doctorQualification: String,
    ) -> Unit,
    onUpdateClinic: (
        clinic: Clinic,
        clinicName: String,
        townOrCity: String,
        doctorName: String,
        specialization: String,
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
    ) -> Unit,
    onSaveDoctor: (DoctorProfile) -> Unit,
    onSetDoctorActive: (String, Boolean) -> Unit,
    onRemoveDoctor: (String) -> Unit,
    onUpdateDoctorLocation: (Clinic, DoctorLocationStatus, DoctorProfile) -> Unit,
    onSaveDoctorAvailabilityPlan: (Clinic, DoctorProfile, String, String, AvailabilityStatus, String, String) -> Unit,
    onResetDoctorAvailabilityPlan: (Clinic, DoctorProfile, List<String>) -> Unit,
    onSaveReceptionist: (ReceptionistProfile) -> Unit,
    onSetReceptionistActive: (String, Boolean) -> Unit,
    onReassignAppointment: (Appointment, String, String, String) -> Unit,
    onUpdateClinicDrive: (Clinic, Boolean, String, String, Boolean) -> Unit,
    onPerformDriveBackup: ((Clinic, List<Appointment>, List<PatientProfileRecord>, String, (Result<DriveBackupResult>) -> Unit) -> Unit)? = null,
    onListClinicDriveBackups: ((Clinic, String, (Result<List<DriveBackupFileItem>>) -> Unit) -> Unit)? = null,
    onValidateDriveRestoreFile: ((Clinic, String, String, (Result<DriveRestoreValidation>) -> Unit) -> Unit)? = null,
    onConfirmDriveBackupRestore: ((Clinic, DriveRestoreValidation, (Result<Int>) -> Unit) -> Unit)? = null,
    onUpdateWhatsAppSettings: (Clinic, Boolean, String) -> Unit,
    onUpdateVoiceAlerts: (Clinic, Boolean) -> Unit,
    onSelectTheme: (Clinic, String) -> Unit,
    onSendCampaign: (Clinic, String, String, String) -> Unit,
) {
    val createNewMode = selectedClinic == null
    val canEditSelected = createNewMode || hasAdminAccess
    var adminSection by rememberSaveable(selectedClinic?.id) { mutableIntStateOf(0) }
    var reassignmentAppointmentId by rememberSaveable(selectedClinic?.id) { mutableStateOf("") }

    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Column(modifier = Modifier.widthIn(max = 680.dp).fillMaxSize()) {
            if (!createNewMode && selectedClinic != null) {
                FlowRow(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    FilterChip(
                        selected = adminSection == 0,
                        onClick = { adminSection = 0 },
                        leadingIcon = { Icon(Icons.Filled.LocalHospital, contentDescription = null, modifier = Modifier.size(18.dp)) },
                        label = { Text("Profile") },
                        modifier = Modifier.testTag("admin_tab_profile"),
                    )
                    FilterChip(
                        selected = adminSection == 1,
                        onClick = { adminSection = 1 },
                        leadingIcon = { Icon(Icons.Filled.MedicalServices, contentDescription = null, modifier = Modifier.size(18.dp)) },
                        label = { Text("Doctors (${doctors.count { !it.isRemoved }})") },
                        modifier = Modifier.testTag("admin_tab_doctors"),
                    )
                    FilterChip(
                        selected = adminSection == 2,
                        onClick = { adminSection = 2 },
                        leadingIcon = { Icon(Icons.Filled.EventAvailable, contentDescription = null, modifier = Modifier.size(18.dp)) },
                        label = { Text("Doctor Status") },
                        modifier = Modifier.testTag("admin_tab_doctor_status"),
                    )
                    FilterChip(
                        selected = adminSection == 3,
                        onClick = { adminSection = 3 },
                        leadingIcon = { Icon(Icons.Filled.SupportAgent, contentDescription = null, modifier = Modifier.size(18.dp)) },
                        label = { Text("Reception (${receptionists.size})") },
                        modifier = Modifier.testTag("admin_tab_receptionists"),
                    )
                    FilterChip(
                        selected = adminSection == 4,
                        onClick = { adminSection = 4 },
                        leadingIcon = { Icon(Icons.Filled.Campaign, contentDescription = null, modifier = Modifier.size(18.dp)) },
                        label = { Text("Outreach & Drive") },
                        modifier = Modifier.testTag("admin_tab_outreach"),
                    )
                    FilterChip(
                        selected = adminSection == 5,
                        onClick = { adminSection = 5 },
                        leadingIcon = { Icon(Icons.Filled.Palette, contentDescription = null, modifier = Modifier.size(18.dp)) },
                        label = { Text("Appearance") },
                        modifier = Modifier.testTag("admin_tab_appearance"),
                    )
                }
            }

            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                if (createNewMode || adminSection == 0) {
                    item(key = "admin_licence_card") {
                        AdminLicenceCard(licenceDisplay = licenceDisplay, onRefreshLicence = onRefreshLicence)
                    }
                    item(key = "admin_clinic_profile_card") {
                        ClinicProfileAndSetupCard(
                            selectedClinic = selectedClinic,
                            currentUserEmail = currentUserEmail,
                            createNewMode = createNewMode,
                            canEditSelected = canEditSelected,
                            isBusy = isBusy,
                            strings = strings,
                            onCreateClinic = onCreateClinic,
                            onUpdateClinic = onUpdateClinic,
                        )
                    }
                    if (!createNewMode && selectedClinic != null) {
                        item(key = "patient_portal_share_card") {
                            PatientPortalShareCard(selectedClinic)
                        }
                        item(key = "admin_today_activity_card") {
                            AdminQueueMonitorCard(
                                clinicId = selectedClinic.id,
                                doctors = doctors,
                                appointments = appointments,
                                canEditSelected = canEditSelected,
                                isBusy = isBusy,
                                onRequestReassign = { appt -> reassignmentAppointmentId = appt.id },
                            )
                        }
                    }
                    item(key = "diagnostic_card") {
                        AdminDiagnosticsCard(currentUserId, currentUserEmail)
                    }
                }

                if (!createNewMode && selectedClinic != null && adminSection == 1) {
                    item(key = "doctor_directory_card") {
                        AdminDoctorsSectionCard(
                            selectedClinic = selectedClinic,
                            doctors = doctors,
                            appointments = appointments,
                            canEditSelected = canEditSelected,
                            isBusy = isBusy,
                            onSaveDoctor = onSaveDoctor,
                            onSetDoctorActive = onSetDoctorActive,
                            onRemoveDoctor = onRemoveDoctor,
                        )
                    }
                    item(key = "doctor_queue_monitor_card") {
                        AdminQueueMonitorCard(
                            clinicId = selectedClinic.id,
                            doctors = doctors,
                            appointments = appointments,
                            canEditSelected = canEditSelected,
                            isBusy = isBusy,
                            onRequestReassign = { appt -> reassignmentAppointmentId = appt.id },
                        )
                    }
                }

                if (!createNewMode && selectedClinic != null && adminSection == 2) {
                    item(key = "admin_doctor_status_card") {
                        AdminDoctorStatusSectionCard(
                            selectedClinic = selectedClinic,
                            doctors = doctors,
                            doctorAvailabilityPlans = doctorAvailabilityPlans,
                            canEditSelected = canEditSelected,
                            isBusy = isBusy,
                            strings = strings,
                            onUpdateDoctorLocation = onUpdateDoctorLocation,
                            onSaveDoctorAvailabilityPlan = onSaveDoctorAvailabilityPlan,
                            onResetDoctorAvailabilityPlan = onResetDoctorAvailabilityPlan,
                        )
                    }
                }

                if (!createNewMode && selectedClinic != null && adminSection == 3) {
                    item(key = "admin_receptionists_card") {
                        AdminReceptionistsSectionCard(
                            selectedClinic = selectedClinic,
                            receptionists = receptionists,
                            canEditSelected = canEditSelected,
                            isBusy = isBusy,
                            onSaveReceptionist = onSaveReceptionist,
                            onSetReceptionistActive = onSetReceptionistActive,
                            onSyncUidOverrides = { docs, recs ->
                                onUpdateClinic(
                                    selectedClinic,
                                    selectedClinic.clinicName,
                                    selectedClinic.townOrCity,
                                    selectedClinic.doctorName,
                                    selectedClinic.doctorSpecialization,
                                    selectedClinic.upiId,
                                    selectedClinic.upiPayeeName,
                                    selectedClinic.upiQrImageData,
                                    selectedClinic.logoImageData,
                                    selectedClinic.address,
                                    selectedClinic.contactNumber,
                                    selectedClinic.whatsappNumber,
                                    selectedClinic.email,
                                    selectedClinic.workingDays,
                                    selectedClinic.workingHours,
                                    selectedClinic.clinicInfo,
                                    selectedClinic.minAdvanceInr,
                                    selectedClinic.dailyCapacity,
                                    selectedClinic.sundayClosed,
                                    docs + recs,
                                    docs,
                                    recs,
                                )
                            },
                        )
                    }
                }

                if (!createNewMode && selectedClinic != null && adminSection == 5) {
                    item(key = "admin_appearance_card") {
                        AdminAppearanceSectionCard(
                            selectedClinic = selectedClinic,
                            canEditSelected = canEditSelected,
                            isBusy = isBusy,
                            onSelectTheme = onSelectTheme,
                        )
                    }
                }

                if (!createNewMode && selectedClinic != null && adminSection == 4) {
                    item(key = "admin_outreach_drive_card") {
                        AdminOutreachAndDriveSectionCard(
                            selectedClinic = selectedClinic,
                            appointments = appointments,
                            patientDirectoryRecords = patientDirectory,
                            voiceAlertLogs = voiceAlertLogs,
                            canEditSelected = canEditSelected,
                            isBusy = isBusy,
                            onUpdateClinicDrive = onUpdateClinicDrive,
                            onPerformDriveBackup = onPerformDriveBackup,
                            onListClinicDriveBackups = onListClinicDriveBackups,
                            onValidateDriveRestoreFile = onValidateDriveRestoreFile,
                            onConfirmDriveBackupRestore = onConfirmDriveBackupRestore,
                            onUpdateWhatsAppSettings = onUpdateWhatsAppSettings,
                            onUpdateVoiceAlerts = onUpdateVoiceAlerts,
                            onSendCampaign = onSendCampaign,
                        )
                    }
                }

                item { Spacer(modifier = Modifier.height(16.dp)) }
            }
        }

        val reassignmentTarget = appointments.firstOrNull { it.id == reassignmentAppointmentId }
        if (reassignmentTarget != null) {
            AdminReassignDialog(
                target = reassignmentTarget,
                doctors = doctors,
                canEditSelected = canEditSelected,
                isBusy = isBusy,
                onDismiss = { reassignmentAppointmentId = "" },
                onConfirm = { appt, docId, dateKey, reason ->
                    onReassignAppointment(appt, docId, dateKey, reason)
                    reassignmentAppointmentId = ""
                },
            )
        }
    }
}
