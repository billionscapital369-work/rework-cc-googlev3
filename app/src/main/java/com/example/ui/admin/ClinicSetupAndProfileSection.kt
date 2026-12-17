package com.example.ui.admin

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.graphics.Bitmap
import android.print.PrintAttributes
import android.print.PrintManager
import android.util.Base64
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AddBusiness
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.LocalHospital
import androidx.compose.material.icons.filled.Save
import androidx.compose.material3.Button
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
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.example.BuildConfig
import com.example.R
import com.example.domain.Clinic
import com.example.localization.LocalizedStrings
import com.example.ui.theme.TokenMonoFontFamily
import com.example.util.ImageEncodingHelper
import com.google.firebase.FirebaseApp
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.MultiFormatWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import kotlinx.coroutines.launch

@Composable
internal fun AdminLicenceCard(
    licenceDisplay: com.example.domain.LicenceDisplayState,
    onRefreshLicence: (() -> Unit)? = null,
) {
    Card(
        modifier = Modifier.fillMaxWidth().testTag("admin_licence_status"),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("ClinicQueue Licence", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Surface(
                    color = if (licenceDisplay.showExpiryReminder) {
                        MaterialTheme.colorScheme.errorContainer
                    } else {
                        MaterialTheme.colorScheme.primaryContainer
                    },
                    shape = RoundedCornerShape(8.dp),
                ) {
                    Text(
                        text = licenceDisplay.badgeTitle,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.Bold,
                        color = if (licenceDisplay.showExpiryReminder) {
                            MaterialTheme.colorScheme.error
                        } else {
                            MaterialTheme.colorScheme.primary
                        },
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                    )
                }
            }
            Text("Licence type: ${licenceDisplay.typeLabel}")
            if (!licenceDisplay.isLifetime) {
                Text(
                    "Expires: ${licenceDisplay.expiryDisplay ?: "Not provided by licence service"}",
                    fontWeight = FontWeight.Medium,
                )
                licenceDisplay.daysRemaining?.let { days ->
                    Text(
                        "Days remaining: $days",
                        fontWeight = FontWeight.Bold,
                        color = if (days <= 15) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                    )
                }
            }
            if (onRefreshLicence != null) {
                OutlinedButton(
                    onClick = onRefreshLicence,
                    modifier = Modifier.testTag("refresh_licence_button"),
                ) {
                    Text("Refresh Licence Status")
                }
            }
        }
    }
}

@Composable
internal fun ClinicProfileAndSetupCard(
    selectedClinic: Clinic?,
    currentUserEmail: String,
    createNewMode: Boolean,
    canEditSelected: Boolean,
    isBusy: Boolean,
    strings: LocalizedStrings,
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
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var clinicName by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) "" else selectedClinic?.clinicName.orEmpty())
    }
    var townOrCity by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) "" else selectedClinic?.townOrCity.orEmpty())
    }
    var address by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) "" else selectedClinic?.address.orEmpty())
    }
    var contactNumber by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) "" else selectedClinic?.contactNumber.orEmpty())
    }
    var whatsappNumber by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) "" else selectedClinic?.whatsappNumber.orEmpty())
    }
    var clinicEmail by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) currentUserEmail else selectedClinic?.email.orEmpty())
    }
    var workingDays by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf(
            if (createNewMode) setOf(1, 2, 3, 4, 5, 6)
            else selectedClinic?.workingDays?.toSet()?.ifEmpty { setOf(1, 2, 3, 4, 5, 6) } ?: setOf(1, 2, 3, 4, 5, 6)
        )
    }
    var workingHours by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) "09:00 AM - 07:00 PM" else selectedClinic?.workingHours.orEmpty().ifBlank { "09:00 AM - 07:00 PM" })
    }
    var clinicInfo by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) "" else selectedClinic?.clinicInfo.orEmpty())
    }
    var logoImageData by remember(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) "" else selectedClinic?.logoImageData.orEmpty())
    }
    var doctorName by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) "" else selectedClinic?.doctorName.orEmpty())
    }
    var specialization by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) "" else selectedClinic?.doctorSpecialization.orEmpty())
    }
    var firstDoctorDesignation by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf("Consultant")
    }
    var firstDoctorQualification by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf("")
    }
    var upiId by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) "" else selectedClinic?.upiId.orEmpty())
    }
    var upiPayeeName by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) "" else selectedClinic?.upiPayeeName.orEmpty())
    }
    var upiQrImageData by remember(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) "" else selectedClinic?.upiQrImageData.orEmpty())
    }
    var minAdvanceText by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) "100" else (selectedClinic?.minAdvanceInr ?: 100L).toString())
    }
    var capacityText by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) "40" else (selectedClinic?.dailyCapacity ?: 40L).toString())
    }
    var sundayClosed by rememberSaveable(selectedClinic?.id, createNewMode) {
        mutableStateOf(if (createNewMode) true else (selectedClinic?.sundayClosed ?: true))
    }

    val logoImagePicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) {
            scope.launch {
                ImageEncodingHelper.encodeImageUriToDataUrl(context, uri, cropToSquare = true)
                    .onSuccess { logoImageData = it }
                    .onFailure { Toast.makeText(context, it.message ?: "Could not load clinic logo.", Toast.LENGTH_LONG).show() }
            }
        }
    }
    val qrImagePicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) {
            scope.launch {
                ImageEncodingHelper.encodeImageUriToDataUrl(context, uri, maxDimensionPx = 480, maxDataUrlChars = 400_000)
                    .onSuccess { upiQrImageData = it }
                    .onFailure { Toast.makeText(context, it.message ?: "Could not load QR image.", Toast.LENGTH_LONG).show() }
            }
        }
    }

    val logoPreviewBitmap = remember(logoImageData) { ImageEncodingHelper.decodeBase64ImageBitmap(logoImageData) }
    val qrPreviewBitmap = remember(upiQrImageData) { ImageEncodingHelper.decodeBase64ImageBitmap(upiQrImageData) }

    Card(
        modifier = Modifier.fillMaxWidth().testTag("admin_clinic_profile_card"),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(
                text = if (createNewMode) "First-Time Clinic Setup" else strings.clinicSettingsTitle,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = if (createNewMode) {
                    "Set up your clinic once. Your clinic branding, contacts, UPI payment QR, and first doctor will appear automatically in Android and the Patient PWA."
                } else {
                    "Update your single-clinic profile, logo, working schedule, and UPI collection settings."
                },
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Surface(
                    color = MaterialTheme.colorScheme.primaryContainer,
                    shape = RoundedCornerShape(14.dp),
                    modifier = Modifier.size(64.dp),
                ) {
                    if (logoPreviewBitmap != null) {
                        Image(
                            bitmap = logoPreviewBitmap.asImageBitmap(),
                            contentDescription = "Clinic logo preview",
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                    } else {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(Icons.Filled.LocalHospital, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(30.dp))
                        }
                    }
                }
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Clinic Logo", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(
                            onClick = { logoImagePicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                            enabled = canEditSelected && !isBusy,
                        ) { Text(if (logoImageData.isBlank()) "Upload Logo" else "Replace Logo") }
                        if (logoImageData.isNotBlank()) {
                            TextButton(onClick = { logoImageData = "" }, enabled = canEditSelected && !isBusy) { Text("Remove") }
                        }
                    }
                }
            }

            OutlinedTextField(value = clinicName, onValueChange = { clinicName = it.take(100) }, label = { Text("Hospital / Clinic Name *") }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("admin_clinic_name_input"))
            OutlinedTextField(value = townOrCity, onValueChange = { townOrCity = it.take(80) }, label = { Text("Town / City / Village *") }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("admin_town_input"))
            OutlinedTextField(value = address, onValueChange = { address = it.take(240) }, label = { Text("Full Clinic Address") }, minLines = 2, modifier = Modifier.fillMaxWidth())
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(value = contactNumber, onValueChange = { contactNumber = it.take(20) }, label = { Text("Contact Phone") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone), singleLine = true, modifier = Modifier.weight(1f))
                OutlinedTextField(value = whatsappNumber, onValueChange = { whatsappNumber = it.take(20) }, label = { Text("WhatsApp Number") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone), singleLine = true, modifier = Modifier.weight(1f))
            }
            OutlinedTextField(value = clinicEmail, onValueChange = { clinicEmail = it.trim().take(120) }, label = { Text("Clinic Email") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), singleLine = true, modifier = Modifier.fillMaxWidth())

            Text("Clinic Working Days", style = MaterialTheme.typography.labelLarge)
            Row(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat").forEachIndexed { day, label ->
                    FilterChip(
                        selected = day in workingDays,
                        onClick = {
                            workingDays = if (day in workingDays) workingDays - day else workingDays + day
                            if (day == 0) sundayClosed = 0 !in workingDays
                        },
                        label = { Text(label) },
                        enabled = canEditSelected && !isBusy,
                    )
                }
            }
            OutlinedTextField(value = workingHours, onValueChange = { workingHours = it.take(80) }, label = { Text("General Working Hours (e.g. 09:00 AM - 07:00 PM)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(value = clinicInfo, onValueChange = { clinicInfo = it.take(400) }, label = { Text("Clinic Information (shown to patients)") }, minLines = 2, modifier = Modifier.fillMaxWidth())

            HorizontalDivider()
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Surface(color = MaterialTheme.colorScheme.primary, shape = RoundedCornerShape(6.dp)) {
                    Text(
                        "Doctor No. 1",
                        style = MaterialTheme.typography.labelSmall.copy(fontFamily = TokenMonoFontFamily),
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onPrimary,
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                }
                Text("Clinic Owner & Primary Doctor (DR001)", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
            }
            OutlinedTextField(value = doctorName, onValueChange = { doctorName = it.take(80) }, label = { Text("Consulting Doctor Name *") }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("admin_doctor_name_input"))
            if (createNewMode) {
                OutlinedTextField(value = firstDoctorDesignation, onValueChange = { firstDoctorDesignation = it.take(80) }, label = { Text("Designation (e.g. Chief Consultant)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(value = specialization, onValueChange = { specialization = it.take(80) }, label = { Text("Speciality *") }, singleLine = true, modifier = Modifier.weight(1f).testTag("admin_specialization_input"))
                if (createNewMode) {
                    OutlinedTextField(value = firstDoctorQualification, onValueChange = { firstDoctorQualification = it.take(80) }, label = { Text("Qualification (e.g. MBBS, MD)") }, singleLine = true, modifier = Modifier.weight(1f))
                }
            }

            HorizontalDivider()
            Text("UPI Payment & Queue Defaults", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
            OutlinedTextField(value = upiId, onValueChange = { upiId = it.trim().take(100) }, label = { Text("Clinic Normal UPI ID * (e.g. clinic@upi)") }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("admin_upi_id_input"))
            OutlinedTextField(value = upiPayeeName, onValueChange = { upiPayeeName = it.take(80) }, label = { Text("UPI Payee Display Name") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Patient UPI Payment QR", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                qrPreviewBitmap?.let {
                    Image(bitmap = it.asImageBitmap(), contentDescription = "Uploaded clinic UPI payment QR", modifier = Modifier.size(180.dp))
                } ?: Text("No payment QR image uploaded yet.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = { qrImagePicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                        enabled = canEditSelected && !isBusy,
                    ) { Text(if (upiQrImageData.isBlank()) "Upload QR Image" else "Replace QR Image") }
                    if (upiQrImageData.isNotBlank()) {
                        TextButton(onClick = { upiQrImageData = "" }, enabled = canEditSelected && !isBusy) { Text("Remove") }
                    }
                }
            }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(value = minAdvanceText, onValueChange = { minAdvanceText = it.filter { c -> c.isDigit() }.take(5) }, label = { Text("Min Advance (INR)") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), singleLine = true, modifier = Modifier.weight(1f).testTag("admin_min_advance_input"))
                OutlinedTextField(value = capacityText, onValueChange = { capacityText = it.filter { c -> c.isDigit() }.take(3) }, label = { Text("Daily Capacity") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), singleLine = true, modifier = Modifier.weight(1f).testTag("admin_capacity_input"))
            }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("Closed on Sundays by default", style = MaterialTheme.typography.bodyLarge)
                Switch(
                    checked = sundayClosed,
                    onCheckedChange = { closed ->
                        sundayClosed = closed
                        workingDays = if (closed) workingDays - 0 else workingDays + 0
                    },
                    enabled = canEditSelected && !isBusy,
                )
            }

            val validClinicInputs = clinicName.trim().length >= 2 &&
                townOrCity.trim().length >= 2 &&
                doctorName.trim().length >= 2 &&
                specialization.trim().length >= 2 &&
                upiId.contains("@")
            Button(
                onClick = {
                    val advance = minAdvanceText.toLongOrNull() ?: 100L
                    val cap = (capacityText.toLongOrNull() ?: 40L).coerceIn(1L, 500L)
                    val sortedDays = workingDays.sorted().ifEmpty { listOf(1, 2, 3, 4, 5, 6) }
                    if (createNewMode) {
                        onCreateClinic(
                            clinicName, townOrCity, doctorName, specialization,
                            upiId, upiPayeeName, upiQrImageData,
                            logoImageData, address, contactNumber, whatsappNumber,
                            clinicEmail, sortedDays, workingHours, clinicInfo,
                            advance, cap, sundayClosed,
                            firstDoctorDesignation, firstDoctorQualification,
                        )
                    } else if (selectedClinic != null && canEditSelected) {
                        val docs = selectedClinic.doctorUids.filter { it != selectedClinic.ownerUid }
                        val recs = selectedClinic.receptionistUids.filter { it != selectedClinic.ownerUid }
                        onUpdateClinic(
                            selectedClinic, clinicName, townOrCity, doctorName, specialization,
                            upiId, upiPayeeName, upiQrImageData,
                            logoImageData, address, contactNumber, whatsappNumber,
                            clinicEmail, sortedDays, workingHours, clinicInfo,
                            advance, cap, sundayClosed,
                            docs + recs, docs, recs,
                        )
                    }
                },
                enabled = !isBusy && canEditSelected && validClinicInputs,
                modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp).testTag("admin_save_clinic_button"),
                shape = RoundedCornerShape(14.dp),
            ) {
                Icon(if (createNewMode) Icons.Filled.AddBusiness else Icons.Filled.Save, contentDescription = null)
                Spacer(modifier = Modifier.width(8.dp))
                Text(if (createNewMode) strings.createClinicBtn else strings.saveClinicBtn, fontWeight = FontWeight.Bold)
            }
        }
    }
}

@Composable
internal fun PatientPortalShareCard(clinic: Clinic) {
    val context = LocalContext.current
    val patientPortalUrl = "https://gen-lang-client-0473210133.web.app/?clinicId=${Uri.encode(clinic.id)}"
    val patientPortalQr = remember(patientPortalUrl) { createQrBitmap(patientPortalUrl, 720) }
    Card(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface), elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)) {
        Column(modifier = Modifier.fillMaxWidth().padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("Patient Booking Link & QR Code", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            Text("Display this QR at your clinic so patients can open the Patient Booking Portal and see live queues.", style = MaterialTheme.typography.bodyMedium)
            Image(bitmap = patientPortalQr.asImageBitmap(), contentDescription = "QR code for ClinicQueue patient booking", modifier = Modifier.width(220.dp).height(220.dp))
            Text(patientPortalUrl, style = MaterialTheme.typography.bodySmall.copy(fontFamily = TokenMonoFontFamily))
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(onClick = {
                    val sendIntent = Intent(Intent.ACTION_SEND).apply {
                        type = "text/plain"
                        putExtra(Intent.EXTRA_SUBJECT, "${clinic.clinicName} — Patient Booking")
                        putExtra(Intent.EXTRA_TEXT, "Book your clinic visit at ${clinic.clinicName}: $patientPortalUrl")
                    }
                    context.startActivity(Intent.createChooser(sendIntent, "Share patient booking link"))
                }, modifier = Modifier.weight(1f).heightIn(min = 48.dp)) { Text("Share Link") }
                Button(onClick = { printPatientPortalQr(context, clinic.clinicName, patientPortalUrl, patientPortalQr) }, modifier = Modifier.weight(1f).heightIn(min = 48.dp)) { Text("Print QR") }
            }
        }
    }
}

@Composable
internal fun AdminDiagnosticsCard(
    currentUserId: String,
    currentUserEmail: String,
) {
    val context = LocalContext.current
    val dbId = remember(context) { context.getString(R.string.firestore_database_id) }
    val firebaseProjectId = remember {
        runCatching { FirebaseApp.getInstance().options.projectId }.getOrNull().orEmpty().ifBlank { "Unavailable" }
    }
    Card(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f)),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Account & Live Cloud Diagnostics", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Text("Signed in: $currentUserEmail", style = MaterialTheme.typography.bodySmall)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(text = "Admin UID: $currentUserId", style = MaterialTheme.typography.bodySmall.copy(fontFamily = TokenMonoFontFamily), modifier = Modifier.weight(1f))
                IconButton(
                    onClick = {
                        val cb = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        cb.setPrimaryClip(ClipData.newPlainText("Admin UID", currentUserId))
                        Toast.makeText(context, "UID copied", Toast.LENGTH_SHORT).show()
                    }
                ) { Icon(Icons.Filled.ContentCopy, contentDescription = "Copy Admin UID") }
            }
            Surface(color = MaterialTheme.colorScheme.surface, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("Build: v${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE}) • ${BuildConfig.APPLICATION_ID}", style = MaterialTheme.typography.labelMedium)
                    Text("Firebase Project: $firebaseProjectId", style = MaterialTheme.typography.labelSmall.copy(fontFamily = TokenMonoFontFamily))
                    Text("Firestore DB: $dbId", style = MaterialTheme.typography.labelSmall.copy(fontFamily = TokenMonoFontFamily))
                }
            }
        }
    }
}

private fun createQrBitmap(content: String, size: Int): Bitmap {
    val hints = mapOf(EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.H, EncodeHintType.MARGIN to 2)
    val matrix = MultiFormatWriter().encode(content, BarcodeFormat.QR_CODE, size, size, hints)
    return Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888).apply {
        for (x in 0 until size) for (y in 0 until size) setPixel(x, y, if (matrix[x, y]) android.graphics.Color.BLACK else android.graphics.Color.WHITE)
    }
}

private fun printPatientPortalQr(context: Context, clinicName: String, patientPortalUrl: String, qrBitmap: Bitmap) {
    val printManager = context.getSystemService(Context.PRINT_SERVICE) as PrintManager
    val webView = WebView(context)
    val bytes = java.io.ByteArrayOutputStream().also { qrBitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    val encodedQr = Base64.encodeToString(bytes, Base64.NO_WRAP)
    webView.settings.javaScriptEnabled = false
    webView.webViewClient = object : WebViewClient() {
        override fun onPageFinished(view: WebView, url: String?) {
            printManager.print(
                "$clinicName Patient Booking QR",
                view.createPrintDocumentAdapter("ClinicQueue-Patient-Booking-QR"),
                PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).setColorMode(PrintAttributes.COLOR_MODE_COLOR).build(),
            )
        }
    }
    val safeName = android.text.Html.escapeHtml(clinicName.ifBlank { "ClinicQueue" })
    val html = "<html><body style='font-family:Arial;text-align:center;padding:32px'><h1>$safeName</h1><p>Scan this QR code to book your visit online.</p><img src='data:image/png;base64,$encodedQr' style='width:65%;max-width:480px'/><p>$patientPortalUrl</p></body></html>"
    webView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null)
}
