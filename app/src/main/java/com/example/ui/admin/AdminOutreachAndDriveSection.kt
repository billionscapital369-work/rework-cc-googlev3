package com.example.ui.admin

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Campaign
import androidx.compose.material.icons.filled.Chat
import androidx.compose.material.icons.filled.CloudDownload
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.OpenInNew
import androidx.compose.material.icons.filled.People
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material.icons.filled.VolumeUp
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.auth.DriveAuthOutcome
import com.example.auth.GoogleDriveOAuthHelper
import com.example.domain.QueueStatus
import com.example.domain.Appointment
import com.example.domain.Clinic
import com.example.domain.PatientProfileRecord
import com.example.domain.VoiceAlertLogRecord
import com.example.ui.theme.TokenMonoFontFamily
import com.example.util.DriveBackupFileItem
import com.example.util.DriveBackupResult
import com.example.util.DriveRestoreValidation
import com.example.util.GoogleDriveService
import com.example.util.KannadaVoiceAlertHelper
import kotlinx.coroutines.launch

private tailrec fun Context?.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

@Composable
internal fun AdminOutreachAndDriveSectionCard(
    selectedClinic: Clinic,
    appointments: List<Appointment>,
    patientDirectoryRecords: List<PatientProfileRecord> = emptyList(),
    voiceAlertLogs: List<VoiceAlertLogRecord> = emptyList(),
    canEditSelected: Boolean,
    isBusy: Boolean,
    onUpdateClinicDrive: (Clinic, Boolean, String, String, Boolean) -> Unit,
    onPerformDriveBackup: ((Clinic, List<Appointment>, List<PatientProfileRecord>, String, (Result<DriveBackupResult>) -> Unit) -> Unit)? = null,
    onListClinicDriveBackups: ((Clinic, String, (Result<List<DriveBackupFileItem>>) -> Unit) -> Unit)? = null,
    onValidateDriveRestoreFile: ((Clinic, String, String, (Result<DriveRestoreValidation>) -> Unit) -> Unit)? = null,
    onConfirmDriveBackupRestore: ((Clinic, DriveRestoreValidation, (Result<Int>) -> Unit) -> Unit)? = null,
    onUpdateWhatsAppSettings: (Clinic, Boolean, String) -> Unit,
    onUpdateVoiceAlerts: (Clinic, Boolean) -> Unit,
    onSendCampaign: (Clinic, String, String, String) -> Unit,
) {
    val context = LocalContext.current
    val activity = remember(context) { context.findActivity() }
    val scope = rememberCoroutineScope()

    var whatsappKeyInput by rememberSaveable(selectedClinic.id) { mutableStateOf(selectedClinic.whatsappApiKey) }
    var campaignType by rememberSaveable(selectedClinic.id) { mutableStateOf("APPOINTMENT_REMINDER") }
    var campaignTitle by rememberSaveable(selectedClinic.id) { mutableStateOf("") }
    var campaignMessage by rememberSaveable(selectedClinic.id) { mutableStateOf("") }
    var targetVillageFilter by rememberSaveable(selectedClinic.id) { mutableStateOf("ALL") }
    var showSendCampaignDialog by remember { mutableStateOf(false) }

    var driveAuthLoading by remember { mutableStateOf(false) }
    var pendingDriveAction by remember { mutableStateOf<String?>(null) }
    var latestBackupResult by remember { mutableStateOf<DriveBackupResult?>(null) }
    var showBackupResultDialog by remember { mutableStateOf(false) }

    var showRestoreDialog by remember { mutableStateOf(false) }
    var isLoadingRestoreFiles by remember { mutableStateOf(false) }
    var isValidatingRestore by remember { mutableStateOf(false) }
    var restoreError by remember { mutableStateOf<String?>(null) }
    var backupFiles by remember { mutableStateOf<List<DriveBackupFileItem>>(emptyList()) }
    var restoreValidation by remember { mutableStateOf<DriveRestoreValidation?>(null) }

    // Merge stored patientDirectory (including restored backups) with live appointment-derived patients
    val patientRecords = remember(appointments, patientDirectoryRecords, selectedClinic.id) {
        val byMobile = linkedMapOf<String, PatientProfileRecord>()
        patientDirectoryRecords.forEach { rec ->
            if (rec.mobileNumber.isNotBlank() && rec.name.isNotBlank()) {
                byMobile[rec.mobileNumber] = rec
            }
        }
        appointments
            .filter { it.patientName.isNotBlank() && it.mobileNumber.isNotBlank() }
            .groupBy { it.mobileNumber }
            .forEach { (mobile, appts) ->
                val latest = appts.maxByOrNull { it.operatingDate } ?: appts.first()
                val existing = byMobile[mobile]
                byMobile[mobile] = PatientProfileRecord(
                    id = existing?.id?.ifBlank { mobile } ?: mobile,
                    clinicId = selectedClinic.id,
                    patientId = existing?.patientId?.ifBlank { "PAT-${mobile.takeLast(4)}" } ?: "PAT-${mobile.takeLast(4)}",
                    name = latest.patientName.ifBlank { existing?.name.orEmpty() },
                    mobileNumber = mobile,
                    village = latest.villageOrTown.ifBlank { existing?.village.orEmpty().ifBlank { "General" } },
                    registrationDate = existing?.registrationDate?.ifBlank { appts.minOf { it.operatingDate } }
                        ?: appts.minOf { it.operatingDate },
                    lastVisitDate = maxOf(latest.operatingDate, existing?.lastVisitDate.orEmpty()),
                    whatsappConsent = existing?.whatsappConsent ?: true,
                    whatsappConsentDate = existing?.whatsappConsentDate?.ifBlank { latest.operatingDate } ?: latest.operatingDate,
                )
            }
        // Hide patients whose appointment history is entirely completed from the active
        // patient list. Keep anyone with a non-completed appointment visible, and retain
        // directory-only patients. This is display filtering only; no Firestore records are changed.
        val completedOnlyMobiles = appointments
            .filter { it.patientName.isNotBlank() && it.mobileNumber.isNotBlank() }
            .groupBy { it.mobileNumber }
            .filterValues { patientAppointments ->
                patientAppointments.isNotEmpty() &&
                    patientAppointments.all { it.queueStatusEnum() == QueueStatus.COMPLETED }
            }
            .keys

        byMobile.values
            .filterNot { it.mobileNumber in completedOnlyMobiles }
            .sortedBy { it.name.lowercase() }
    }

    val villages = remember(patientRecords) {
        listOf("ALL") + patientRecords.map { it.village }.filter { it.isNotBlank() }.distinct().sorted()
    }

    val filteredPatients = remember(patientRecords, targetVillageFilter) {
        if (targetVillageFilter == "ALL") patientRecords
        else patientRecords.filter { it.village.equals(targetVillageFilter, ignoreCase = true) }
    }

    fun executeDriveActionWithToken(action: String, token: String, resolvedEmail: String) {
        when (action) {
            "CONNECT" -> {
                scope.launch {
                    driveAuthLoading = true
                    val hierarchyRes = GoogleDriveService.setupClinicFolderHierarchy(token, selectedClinic.clinicName)
                    driveAuthLoading = false
                    hierarchyRes.onSuccess { hierarchy ->
                        val email = resolvedEmail.ifBlank { selectedClinic.driveAccountEmail }
                        onUpdateClinicDrive(selectedClinic, true, email, hierarchy.rootFolderName, true)
                        Toast.makeText(
                            context,
                            "Google Drive connected (${email.ifBlank { "verified account" }}) with isolated folder '${hierarchy.rootFolderName}'.",
                            Toast.LENGTH_LONG,
                        ).show()
                    }.onFailure { err ->
                        Toast.makeText(context, err.message ?: "Failed to create clinic Drive folders.", Toast.LENGTH_LONG).show()
                    }
                }
            }
            "BACKUP" -> {
                if (onPerformDriveBackup == null) {
                    Toast.makeText(context, "Backup service is unavailable.", Toast.LENGTH_SHORT).show()
                    return
                }
                onPerformDriveBackup(selectedClinic, appointments, patientRecords, token) { result ->
                    result.onSuccess { res ->
                        latestBackupResult = res
                        showBackupResultDialog = true
                    }.onFailure { err ->
                        if (err.message?.contains("401") == true || err.message?.contains("UNAUTHENTICATED", ignoreCase = true) == true) {
                            GoogleDriveOAuthHelper.clearClinicSession(selectedClinic.id)
                        }
                        Toast.makeText(context, err.message ?: "Google Drive backup failed.", Toast.LENGTH_LONG).show()
                    }
                }
            }
            "LIST_RESTORE" -> {
                if (onListClinicDriveBackups == null) {
                    Toast.makeText(context, "Restore service is unavailable.", Toast.LENGTH_SHORT).show()
                    return
                }
                showRestoreDialog = true
                isLoadingRestoreFiles = true
                isValidatingRestore = false
                restoreError = null
                restoreValidation = null
                backupFiles = emptyList()
                onListClinicDriveBackups(selectedClinic, token) { result ->
                    isLoadingRestoreFiles = false
                    result.onSuccess { files ->
                        backupFiles = files
                        if (files.isEmpty()) {
                            restoreError = "No JSON backups found in '02 – Patient Directory Backups' for ${selectedClinic.clinicName}."
                        }
                    }.onFailure { err ->
                        if (err.message?.contains("401") == true) {
                            GoogleDriveOAuthHelper.clearClinicSession(selectedClinic.id)
                        }
                        restoreError = err.message ?: "Unable to list Google Drive backups."
                    }
                }
            }
        }
    }

    val driveAuthLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartIntentSenderForResult(),
    ) { activityResult ->
        val act = activity
        val action = pendingDriveAction
        pendingDriveAction = null
        if (act == null || action == null) {
            driveAuthLoading = false
            return@rememberLauncherForActivityResult
        }
        scope.launch {
            driveAuthLoading = true
            val outcome = GoogleDriveOAuthHelper.handleResolutionResult(
                activity = act,
                resultCode = activityResult.resultCode,
                data = activityResult.data,
                clinicId = selectedClinic.id,
            )
            driveAuthLoading = false
            when (outcome) {
                is DriveAuthOutcome.Authorized -> executeDriveActionWithToken(action, outcome.accessToken, outcome.email)
                is DriveAuthOutcome.Failed -> Toast.makeText(context, outcome.message, Toast.LENGTH_LONG).show()
                is DriveAuthOutcome.ResolutionRequired -> Toast.makeText(context, "Additional consent required.", Toast.LENGTH_SHORT).show()
            }
        }
    }

    fun startAuthorizedDriveAction(action: String, forceRefreshToken: Boolean = false) {
        val act = activity ?: run {
            Toast.makeText(context, "Unable to launch Google Drive authorization from this context.", Toast.LENGTH_SHORT).show()
            return
        }
        if (!forceRefreshToken && action != "CONNECT") {
            val cached = GoogleDriveOAuthHelper.getCachedAccessToken(selectedClinic.id)
            if (cached != null) {
                executeDriveActionWithToken(action, cached, selectedClinic.driveAccountEmail)
                return
            }
        }
        scope.launch {
            driveAuthLoading = true
            val outcome = GoogleDriveOAuthHelper.authorizeClinicDrive(act, selectedClinic.id)
            driveAuthLoading = false
            when (outcome) {
                is DriveAuthOutcome.Authorized -> executeDriveActionWithToken(action, outcome.accessToken, outcome.email)
                is DriveAuthOutcome.ResolutionRequired -> {
                    pendingDriveAction = action
                    driveAuthLauncher.launch(outcome.intentSenderRequest)
                }
                is DriveAuthOutcome.Failed -> Toast.makeText(context, outcome.message, Toast.LENGTH_LONG).show()
            }
        }
    }

    Card(
        modifier = Modifier.fillMaxWidth().testTag("outreach_drive_section_card"),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    "Patient Community, Google Drive & Outreach",
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.weight(1f),
                )
                Icon(Icons.Filled.Sync, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
            }
            Text(
                "Each clinic independently connects its own Google account via OAuth, manages isolated patient directories, conducts village-wise outreach, and sends patient-side Kannada voice readiness notifications.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            // --- 1. MULTI-CLINIC GOOGLE DRIVE INTEGRATION ---
            Card(
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f)),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Icons.Filled.Folder, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Text("Clinic Google Drive Isolation", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleMedium)
                    }
                    Surface(
                        color = MaterialTheme.colorScheme.surface,
                        shape = RoundedCornerShape(8.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                text = if (selectedClinic.driveConnected) {
                                    "Connected Google Account: ${selectedClinic.driveAccountEmail.ifBlank { "Authorized Clinic Google Account" }}"
                                } else {
                                    "Status: Not connected — tap Connect Google Drive to sign in with this clinic's Google account."
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = if (selectedClinic.driveConnected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                                fontWeight = FontWeight.SemiBold,
                            )
                            if (selectedClinic.driveConnected && selectedClinic.driveFolderName.isNotBlank()) {
                                Text(
                                    text = "Root Folder: ${selectedClinic.driveFolderName}",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            if (selectedClinic.driveLastBackupAt.isNotBlank()) {
                                Text(
                                    text = "Last successful backup: ${selectedClinic.driveLastBackupAt}",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.primary,
                                )
                            }
                        }
                    }

                    Text("Dedicated Clinic Folder Structure in Drive:", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp), modifier = Modifier.padding(start = 8.dp)) {
                        Text("• ClinicQueue – ${selectedClinic.clinicName.ifBlank { "Clinic" }}", style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
                        Text("  ├── 01 – Clinic Administration", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text("  ├── 02 – Patient Directory Backups", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text("  ├── 03 – Appointment Reports", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text("  ├── 04 – Village-wise Reports", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text("  ├── 05 – Health Camps & Events", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text("  └── 06 – Data Exports & Backups", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Button(
                            onClick = { startAuthorizedDriveAction("CONNECT", forceRefreshToken = true) },
                            enabled = canEditSelected && !isBusy && !driveAuthLoading,
                            modifier = Modifier.testTag("connect_drive_button"),
                        ) {
                            Text(
                                when {
                                    driveAuthLoading -> "Authorizing..."
                                    selectedClinic.driveConnected -> "Reconnect Drive"
                                    else -> "Connect Google Drive"
                                }
                            )
                        }
                        if (selectedClinic.driveConnected) {
                            OutlinedButton(
                                onClick = {
                                    scope.launch {
                                        GoogleDriveOAuthHelper.revokeClinicDriveToken(selectedClinic.id)
                                        onUpdateClinicDrive(selectedClinic, false, "", "", false)
                                        Toast.makeText(
                                            context,
                                            "Google Drive disconnected. Clinic patient records remain preserved.",
                                            Toast.LENGTH_SHORT,
                                        ).show()
                                    }
                                },
                                enabled = canEditSelected && !isBusy && !driveAuthLoading,
                                modifier = Modifier.testTag("disconnect_drive_button"),
                            ) {
                                Text("Disconnect")
                            }
                        }
                        Button(
                            onClick = { startAuthorizedDriveAction("BACKUP") },
                            enabled = canEditSelected && selectedClinic.driveConnected && !isBusy && !driveAuthLoading,
                            colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.secondary),
                            modifier = Modifier.testTag("backup_drive_button"),
                        ) {
                            Icon(Icons.Filled.Sync, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("Backup Now")
                        }
                        OutlinedButton(
                            onClick = { startAuthorizedDriveAction("LIST_RESTORE") },
                            enabled = canEditSelected && selectedClinic.driveConnected && !isBusy && !driveAuthLoading,
                            modifier = Modifier.testTag("restore_drive_button"),
                        ) {
                            Icon(Icons.Filled.CloudDownload, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(6.dp))
                            Text("Restore Backup")
                        }
                    }
                }
            }

            // --- 2. CENTRAL PATIENT DIRECTORY & VILLAGE-WISE FILTERING ---
            HorizontalDivider()
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("Central Patient Directory (${patientRecords.size})", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    Icon(Icons.Filled.People, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                }
                Text("Filter and review patients by village, mobile number, and consent status.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)

                Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    villages.forEach { village ->
                        FilterChip(
                            selected = targetVillageFilter == village,
                            onClick = { targetVillageFilter = village },
                            label = { Text(village) },
                        )
                    }
                }

                if (filteredPatients.isEmpty()) {
                    Text("No patients found in this village filter.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                } else {
                    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.3f))) {
                        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            filteredPatients.take(8).forEach { patient ->
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(patient.name, fontWeight = FontWeight.Bold, style = MaterialTheme.typography.bodyMedium)
                                        Text("${patient.village} • ${patient.mobileNumber}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                    Surface(
                                        color = MaterialTheme.colorScheme.primaryContainer,
                                        shape = RoundedCornerShape(6.dp),
                                    ) {
                                        Text(
                                            if (patient.whatsappConsent) "Opted-In" else "Pending",
                                            style = MaterialTheme.typography.labelSmall,
                                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                        )
                                    }
                                }
                                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                            }
                            if (filteredPatients.size > 8) {
                                Text(
                                    "+ ${filteredPatients.size - 8} more patients in $targetVillageFilter",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.primary,
                                )
                            }
                        }
                    }
                }
            }

            // --- 3. COMMUNITY HEALTH OUTREACH & CAMPAIGNS ---
            HorizontalDivider()
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("Community Outreach & Broadcast Campaigns", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    Icon(Icons.Filled.Campaign, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                }
                Text("Send compliant awareness messages and health camp alerts to opted-in village communities.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)

                Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf(
                        "APPOINTMENT_REMINDER" to "Appointment Reminder",
                        "HEALTH_CAMP" to "Health Camp / Event",
                        "PREVENTIVE_HEALTH" to "Preventive Care",
                        "WEATHER_ALERT" to "Seasonal Alert",
                    ).forEach { (typeKey, typeLabel) ->
                        FilterChip(
                            selected = campaignType == typeKey,
                            onClick = { campaignType = typeKey },
                            label = { Text(typeLabel) },
                        )
                    }
                }

                OutlinedTextField(
                    value = campaignTitle,
                    onValueChange = { campaignTitle = it.take(80) },
                    label = { Text("Campaign Subject / Title") },
                    singleLine = true,
                    enabled = canEditSelected && !isBusy,
                    modifier = Modifier.fillMaxWidth(),
                )

                OutlinedTextField(
                    value = campaignMessage,
                    onValueChange = { campaignMessage = it.take(300) },
                    label = { Text("Broadcast Message Content") },
                    enabled = canEditSelected && !isBusy,
                    modifier = Modifier.fillMaxWidth(),
                )

                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        enabled = canEditSelected && !isBusy && campaignTitle.isNotBlank() && campaignMessage.isNotBlank(),
                        onClick = { showSendCampaignDialog = true },
                    ) {
                        Icon(Icons.Filled.Campaign, contentDescription = null, modifier = Modifier.padding(end = 6.dp))
                        Text("Dispatch to ${filteredPatients.size} Patients ($targetVillageFilter)")
                    }
                }
            }

            // --- 4. WHATSAPP BUSINESS & KANNADA VOICE READINESS ALERTS ---
            HorizontalDivider()
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("WhatsApp Business & Kannada Voice Alerts", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    Icon(Icons.Filled.Chat, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        "Enable WhatsApp Business API",
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.weight(1f),
                    )
                    Switch(
                        checked = selectedClinic.whatsappEnabled,
                        onCheckedChange = { onUpdateWhatsAppSettings(selectedClinic, it, whatsappKeyInput) },
                        enabled = canEditSelected && !isBusy,
                    )
                }
                OutlinedTextField(
                    value = whatsappKeyInput,
                    onValueChange = { whatsappKeyInput = it.take(120) },
                    label = { Text("WhatsApp Business API Key / Token") },
                    singleLine = true,
                    enabled = canEditSelected && !isBusy,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (whatsappKeyInput != selectedClinic.whatsappApiKey) {
                    OutlinedButton(
                        onClick = { onUpdateWhatsAppSettings(selectedClinic, selectedClinic.whatsappEnabled, whatsappKeyInput) },
                        enabled = canEditSelected && !isBusy,
                    ) {
                        Text("Save WhatsApp Config")
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Automatic Kannada Voice Readiness Alerts", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.bodyMedium)
                        Text("Notifies the next two eligible patients on their own devices: \"ನಿಮ್ಮ ಸರದಿ ಬಂದಿದೆ, ದಯವಿಟ್ಟು ಸಿದ್ಧರಾಗಿ.\" when consultation begins.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Switch(
                        checked = selectedClinic.voiceAlertsEnabled,
                        onCheckedChange = { onUpdateVoiceAlerts(selectedClinic, it) },
                        enabled = canEditSelected && !isBusy,
                    )
                }

                OutlinedButton(
                    onClick = {
                        val started = KannadaVoiceAlertHelper.playReadinessAlert(
                            context = context,
                            customText = KannadaVoiceAlertHelper.DEFAULT_ANNOUNCEMENT,
                            forceEvenIfSilent = true,
                        )
                        Toast.makeText(
                            context,
                            if (started) "Testing Kannada TTS preview: ನಿಮ್ಮ ಸರದಿ ಬಂದಿದೆ, ದಯವಿಟ್ಟು ಸಿದ್ಧರಾಗಿ."
                            else "Device TTS engine unavailable for Kannada audio preview.",
                            Toast.LENGTH_LONG,
                        ).show()
                    },
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(Icons.Filled.VolumeUp, contentDescription = null, modifier = Modifier.padding(end = 8.dp))
                    Text("Test Local Kannada TTS Preview")
                }

                // Recent Voice Alert Activity Log
                if (voiceAlertLogs.isNotEmpty()) {
                    Text("Recent Patient Push & Voice Alert Log (${voiceAlertLogs.size})", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleSmall)
                    Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f))) {
                        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            voiceAlertLogs.take(5).forEach { log ->
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            "${log.queueLabel} • ${log.patientName} (${if (log.queuePosition == 1) "1st in line" else "2nd in line"})",
                                            fontWeight = FontWeight.Bold,
                                            style = MaterialTheme.typography.bodySmall,
                                        )
                                        Text(
                                            "Push: ${if (log.fcmDispatched) "FCM sent" else "Not pushed"} • ${log.announcementText}",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                    Surface(
                                        color = if (log.fcmDispatched) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.errorContainer,
                                        shape = RoundedCornerShape(4.dp),
                                    ) {
                                        Text(
                                            log.deliveryStatus,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = if (log.fcmDispatched) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onErrorContainer,
                                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                        )
                                    }
                                }
                                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.3f))
                            }
                        }
                    }
                }
            }
        }
    }

    // Backup Result Dialog
    if (showBackupResultDialog && latestBackupResult != null) {
        val res = latestBackupResult!!
        AlertDialog(
            onDismissRequest = { showBackupResultDialog = false },
            title = { Text("Backup Uploaded to Google Drive") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("File Name: ${res.fileName}", fontWeight = FontWeight.SemiBold)
                    Text("Drive File ID: ${res.fileId}", style = MaterialTheme.typography.bodySmall.copy(fontFamily = TokenMonoFontFamily))
                    Text("Records Backed Up: ${res.patientCount} patients, ${res.appointmentCount} appointments")
                    Text("Drive Destination: ${selectedClinic.driveFolderName.ifBlank { "ClinicQueue – ${selectedClinic.clinicName}" }} (Folders 02 & 06)")
                    Text("Uploaded At: ${res.timestamp}")
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        showBackupResultDialog = false
                        val browserIntent = Intent(Intent.ACTION_VIEW, Uri.parse(res.viewLink))
                        context.startActivity(browserIntent)
                    },
                ) {
                    Icon(Icons.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("Open in Google Drive")
                }
            },
            dismissButton = {
                TextButton(onClick = { showBackupResultDialog = false }) { Text("Close") }
            },
        )
    }

    // Restore Backup Dialog
    if (showRestoreDialog) {
        AlertDialog(
            onDismissRequest = { if (!isValidatingRestore) showRestoreDialog = false },
            title = { Text("Restore Clinic Data from Google Drive") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        "Target Clinic: ${selectedClinic.clinicName} (${selectedClinic.id})",
                        fontWeight = FontWeight.SemiBold,
                        style = MaterialTheme.typography.bodySmall,
                    )
                    when {
                        isLoadingRestoreFiles -> {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                CircularProgressIndicator(modifier = Modifier.size(20.dp))
                                Text("Loading backups from '02 – Patient Directory Backups'...", style = MaterialTheme.typography.bodySmall)
                            }
                        }
                        isValidatingRestore -> {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                CircularProgressIndicator(modifier = Modifier.size(20.dp))
                                Text("Downloading and validating clinic isolation...", style = MaterialTheme.typography.bodySmall)
                            }
                        }
                        restoreValidation != null -> {
                            val v = restoreValidation!!
                            Surface(
                                color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.5f),
                                shape = RoundedCornerShape(8.dp),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text("Backup Validated for ${selectedClinic.clinicName}", fontWeight = FontWeight.Bold, style = MaterialTheme.typography.titleSmall)
                                    Text("Backup Clinic ID: ${v.clinicId}", style = MaterialTheme.typography.bodySmall.copy(fontFamily = TokenMonoFontFamily))
                                    Text("Backup Timestamp: ${v.backupTimestamp}", style = MaterialTheme.typography.bodySmall)
                                    Text("Patients to restore: ${v.patientCount} • Appointments in file: ${v.appointmentCount}", style = MaterialTheme.typography.bodySmall)
                                }
                            }
                            Text(
                                "Confirming will restore patient directory records into '${selectedClinic.clinicName}' without affecting any other clinic.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        else -> {
                            if (restoreError != null) {
                                Text(restoreError!!, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                            }
                            if (backupFiles.isNotEmpty()) {
                                Text("Select a backup file to validate:", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    backupFiles.take(8).forEach { file ->
                                        Card(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .heightIn(min = 48.dp)
                                                .clickable {
                                                    val token = GoogleDriveOAuthHelper.getCachedAccessToken(selectedClinic.id)
                                                    if (token.isNullOrBlank() || onValidateDriveRestoreFile == null) {
                                                        restoreError = "Drive authorization expired. Close and tap Restore Backup again."
                                                    } else {
                                                        isValidatingRestore = true
                                                        restoreError = null
                                                        onValidateDriveRestoreFile(selectedClinic, file.id, token) { res ->
                                                            isValidatingRestore = false
                                                            res.onSuccess { validation ->
                                                                restoreValidation = validation
                                                            }.onFailure { err ->
                                                                restoreError = err.message ?: "Backup validation failed."
                                                            }
                                                        }
                                                    }
                                                },
                                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                                        ) {
                                            Column(modifier = Modifier.padding(10.dp)) {
                                                Text(file.name, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodySmall)
                                                if (file.createdTime.isNotBlank()) {
                                                    Text("Created: ${file.createdTime}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                if (restoreValidation != null) {
                    Button(
                        enabled = !isBusy,
                        onClick = {
                            val v = restoreValidation!!
                            onConfirmDriveBackupRestore?.invoke(selectedClinic, v) { res ->
                                res.onSuccess {
                                    showRestoreDialog = false
                                    restoreValidation = null
                                }
                            }
                        },
                    ) {
                        Text("Confirm Restore")
                    }
                }
            },
            dismissButton = {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (restoreValidation != null) {
                        TextButton(onClick = { restoreValidation = null }) { Text("Back") }
                    }
                    TextButton(
                        enabled = !isValidatingRestore,
                        onClick = {
                            showRestoreDialog = false
                            restoreValidation = null
                        },
                    ) {
                        Text("Close")
                    }
                }
            },
        )
    }

    if (showSendCampaignDialog) {
        AlertDialog(
            onDismissRequest = { showSendCampaignDialog = false },
            title = { Text("Confirm Campaign Dispatch") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Campaign Type: $campaignType")
                    Text("Target Village: $targetVillageFilter")
                    Text("Recipients with Consent: ${filteredPatients.size} patients")
                    Text("Message Preview:\n\"$campaignMessage\"")
                    Text("Note: Messages are strictly dispatched to opted-in patients only.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val title = campaignTitle.trim()
                        val msg = campaignMessage.trim()
                        showSendCampaignDialog = false
                        onSendCampaign(selectedClinic, campaignType, title, msg)
                        campaignTitle = ""
                        campaignMessage = ""
                        Toast.makeText(context, "Campaign logged for ${filteredPatients.size} opted-in patients.", Toast.LENGTH_LONG).show()
                    },
                ) {
                    Text("Send Now")
                }
            },
            dismissButton = {
                TextButton(onClick = { showSendCampaignDialog = false }) {
                    Text("Cancel")
                }
            },
        )
    }
}

