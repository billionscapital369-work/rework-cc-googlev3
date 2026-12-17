package com.example.ui.patient

import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountBalanceWallet
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Email
import androidx.compose.material.icons.filled.GroupAdd
import androidx.compose.material.icons.filled.LocalHospital
import androidx.compose.material.icons.filled.OpenInNew
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Phone
import androidx.compose.material.icons.filled.Place
import androidx.compose.material.icons.filled.QrCode2
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.VolumeUp
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import com.example.util.KannadaVoiceAlertHelper
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.example.domain.Appointment
import com.example.domain.AvailabilityPlan
import com.example.domain.AvailabilityStatus
import com.example.domain.BookingOutcome
import com.example.domain.Clinic
import com.example.domain.DoctorAvailabilityPlan
import com.example.domain.DoctorProfile
import com.example.domain.MobileOwnership
import com.example.domain.QueueBusinessRules
import com.example.domain.QueueStatus
import com.example.localization.LocalizedStrings
import com.example.ui.components.DoctorLiveStatusCard
import com.example.ui.components.EmptyNoClinicCard
import com.example.ui.components.PaymentStatusChip
import com.example.ui.components.QueueStatusChip
import com.example.ui.components.QueueTokenPill
import com.example.ui.components.ScannableQrCode
import com.example.ui.theme.StatusInTownContainer
import com.example.ui.theme.StatusInTownDarkGreen
import com.example.ui.theme.StatusUnavailableContainer
import com.example.ui.theme.StatusUnavailableRed
import com.example.ui.theme.StatusWarningAmber
import com.example.ui.theme.StatusWarningContainer
import com.example.ui.theme.TokenMonoFontFamily
import com.example.util.ImageEncodingHelper

@Composable
fun PatientBookingScreen(
    selectedClinic: Clinic?,
    doctors: List<DoctorProfile>,
    doctorDirectoryLoading: Boolean,
    doctorDirectoryError: String?,
    onRetryDoctorDirectory: () -> Unit,
    selectedDateKey: String,
    doctorAvailabilityPlans: List<DoctorAvailabilityPlan>,
    availabilityPlans: List<AvailabilityPlan>,
    myAppointments: List<Appointment>,
    lastBookingOutcome: BookingOutcome?,
    isBusy: Boolean,
    strings: LocalizedStrings,
    onSelectDate: (String) -> Unit,
    onConfirmBooking: (
        clinic: Clinic,
        doctor: DoctorProfile,
        dateKey: String,
        patientName: String,
        mobile: String,
        village: String,
        ownership: MobileOwnership,
        upiOpened: Boolean,
    ) -> Unit,
    onStartNewFamilyBooking: () -> Unit,
    onMarkUpiInitiated: (clinicId: String, appointmentId: String) -> Unit,
    onCancelBooking: (clinicId: String, appointmentId: String) -> Unit,
    onNavigateToAdmin: () -> Unit,
) {
    val context = LocalContext.current

    if (selectedClinic == null) {
        Box(
            modifier = Modifier.fillMaxSize().padding(16.dp),
            contentAlignment = Alignment.TopCenter,
        ) {
            EmptyNoClinicCard(
                strings = strings,
                onGoToAdmin = onNavigateToAdmin,
                modifier = Modifier.widthIn(max = 600.dp),
            )
        }
        return
    }

    val activeDoctors = remember(doctors) {
        QueueBusinessRules.sortDoctorsWithDoctor1First(doctors.filter { it.active && !it.isRemoved })
    }
    var selectedDoctorId by rememberSaveable(selectedClinic.id, activeDoctors.joinToString("|") { it.id }) {
        mutableStateOf(activeDoctors.firstOrNull()?.id.orEmpty())
    }
    val selectedDoctor = activeDoctors.firstOrNull { it.id == selectedDoctorId }
    val clinicPlansByDate = remember(availabilityPlans) { availabilityPlans.associateBy { it.dateKey } }
    val selectedDoctorPlansByDate = remember(doctorAvailabilityPlans, selectedDoctor?.id) {
        if (selectedDoctor == null) emptyMap()
        else doctorAvailabilityPlans.filter { it.doctorId == selectedDoctor.id }.associateBy { it.dateKey }
    }
    val upcomingDates = remember { QueueBusinessRules.upcomingIstDateKeys(14) }
    val dateEval = remember(selectedClinic, selectedDoctor, selectedDateKey, selectedDoctorPlansByDate, clinicPlansByDate) {
        QueueBusinessRules.evaluateDoctorDateAvailability(
            clinic = selectedClinic,
            doctor = selectedDoctor,
            dateKey = selectedDateKey,
            doctorPlansByDate = selectedDoctorPlansByDate,
            clinicPlansByDate = clinicPlansByDate,
        )
    }

    var patientName by rememberSaveable { mutableStateOf("") }
    var mobileNumber by rememberSaveable { mutableStateOf("") }
    var villageOrTown by rememberSaveable { mutableStateOf("") }
    var mobileOwnership by rememberSaveable { mutableStateOf(MobileOwnership.PATIENT_OWN.name) }
    var upiOpenedForCurrentForm by rememberSaveable(selectedClinic.id, selectedDateKey) { mutableStateOf(false) }
    var formError by remember { mutableStateOf<String?>(null) }

    val clinicLogoBitmap = remember(selectedClinic.logoImageData) {
        ImageEncodingHelper.decodeBase64ImageBitmap(selectedClinic.logoImageData)
    }
    val uploadedUpiQrBitmap = remember(selectedClinic.upiQrImageData) {
        ImageEncodingHelper.decodeBase64ImageBitmap(selectedClinic.upiQrImageData)
    }
    val upiUri = remember(selectedClinic, selectedDateKey) {
        QueueBusinessRules.buildUpiPaymentUri(
            upiId = selectedClinic.upiId,
            payeeName = selectedClinic.upiPayeeName,
            amountInr = selectedClinic.minAdvanceInr,
            clinicName = selectedClinic.clinicName,
            operatingDate = selectedDateKey,
        )
    }

    fun launchUpiApp(existingAppointmentId: String? = null) {
        upiOpenedForCurrentForm = true
        if (existingAppointmentId != null) {
            onMarkUpiInitiated(selectedClinic.id, existingAppointmentId)
        }
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(upiUri))
        runCatching { context.startActivity(intent) }.onFailure {
            Toast.makeText(
                context,
                "No UPI app found on this device. Scan the QR code using another phone.",
                Toast.LENGTH_LONG,
            ).show()
        }
    }

    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier.widthIn(max = 640.dp).fillMaxSize(),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            // STEP 1 — Single Clinic Profile & Doctor Selection
            item(key = "step_1_clinic") {
                StepSectionHeader(title = strings.step1Clinic)
                Spacer(modifier = Modifier.height(8.dp))
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Card(
                        modifier = Modifier.fillMaxWidth().testTag("single_clinic_profile_card"),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
                    ) {
                        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Surface(
                                    color = MaterialTheme.colorScheme.primaryContainer,
                                    shape = RoundedCornerShape(14.dp),
                                    modifier = Modifier.size(56.dp),
                                ) {
                                    if (clinicLogoBitmap != null) {
                                        Image(
                                            bitmap = clinicLogoBitmap.asImageBitmap(),
                                            contentDescription = selectedClinic.clinicName,
                                            contentScale = ContentScale.Crop,
                                            modifier = Modifier.fillMaxSize(),
                                        )
                                    } else {
                                        Box(contentAlignment = Alignment.Center) {
                                            Icon(
                                                imageVector = Icons.Filled.LocalHospital,
                                                contentDescription = selectedClinic.clinicName,
                                                tint = MaterialTheme.colorScheme.primary,
                                                modifier = Modifier.size(30.dp),
                                            )
                                        }
                                    }
                                }
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(selectedClinic.clinicName, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                                    Text(
                                        listOfNotNull(
                                            selectedClinic.address.takeIf { it.isNotBlank() },
                                            selectedClinic.townOrCity.takeIf { it.isNotBlank() },
                                        ).joinToString(" · "),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                            if (selectedClinic.workingHours.isNotBlank() || selectedClinic.workingDays.isNotEmpty()) {
                                val daysLabel = selectedClinic.workingDays.sorted()
                                    .joinToString(", ") { listOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat").getOrElse(it) { "" } }
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Icon(Icons.Filled.Schedule, contentDescription = null, modifier = Modifier.size(16.dp), tint = MaterialTheme.colorScheme.primary)
                                    Text(
                                        listOfNotNull(daysLabel.takeIf { it.isNotBlank() }, selectedClinic.workingHours.takeIf { it.isNotBlank() }).joinToString(" · "),
                                        style = MaterialTheme.typography.bodySmall,
                                    )
                                }
                            }
                            if (selectedClinic.contactNumber.isNotBlank() || selectedClinic.whatsappNumber.isNotBlank() || selectedClinic.email.isNotBlank()) {
                                Row(modifier = Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    if (selectedClinic.contactNumber.isNotBlank()) {
                                        OutlinedButton(onClick = {
                                            runCatching { context.startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:${selectedClinic.contactNumber}"))) }
                                        }) {
                                            Icon(Icons.Filled.Phone, contentDescription = null, modifier = Modifier.size(16.dp))
                                            Spacer(modifier = Modifier.width(4.dp))
                                            Text(selectedClinic.contactNumber)
                                        }
                                    }
                                    if (selectedClinic.whatsappNumber.isNotBlank()) {
                                        OutlinedButton(onClick = {
                                            val digits = selectedClinic.whatsappNumber.filter { it.isDigit() }
                                            runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/$digits"))) }
                                        }) {
                                            Text("WhatsApp: ${selectedClinic.whatsappNumber}")
                                        }
                                    }
                                    if (selectedClinic.email.isNotBlank()) {
                                        Surface(color = MaterialTheme.colorScheme.surfaceVariant, shape = RoundedCornerShape(8.dp)) {
                                            Row(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                                Icon(Icons.Filled.Email, contentDescription = null, modifier = Modifier.size(14.dp))
                                                Text(selectedClinic.email, style = MaterialTheme.typography.labelSmall)
                                            }
                                        }
                                    }
                                }
                            }
                            if (selectedClinic.clinicInfo.isNotBlank()) {
                                Text(selectedClinic.clinicInfo, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }

                    Text("Choose Your Doctor", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                    when {
                        doctorDirectoryLoading -> {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                                Text("Loading available doctors…", color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                        doctorDirectoryError != null -> {
                            Text("Doctor list could not be loaded: $doctorDirectoryError", color = MaterialTheme.colorScheme.error)
                            TextButton(onClick = onRetryDoctorDirectory) { Text("Retry Doctor List") }
                        }
                        activeDoctors.isEmpty() -> {
                            Text("No active doctors are currently open for booking. Please contact reception.", color = MaterialTheme.colorScheme.error)
                        }
                        else -> {
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                activeDoctors.forEach { doctor ->
                                    val isSelectedDoc = doctor.id == selectedDoctorId
                                    val docPhoto = remember(doctor.photoImageData) {
                                        ImageEncodingHelper.decodeBase64ImageBitmap(doctor.photoImageData)
                                    }
                                    Card(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable { selectedDoctorId = doctor.id }
                                            .testTag("patient_doctor_${doctor.id}"),
                                        colors = CardDefaults.cardColors(
                                            containerColor = if (isSelectedDoc) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.55f)
                                            else MaterialTheme.colorScheme.surface,
                                        ),
                                        border = BorderStroke(
                                            width = if (isSelectedDoc) 2.dp else 1.dp,
                                            color = if (isSelectedDoc) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                                        ),
                                    ) {
                                        Column(
                                            modifier = Modifier.fillMaxWidth().padding(12.dp),
                                            verticalArrangement = Arrangement.spacedBy(6.dp),
                                        ) {
                                            Row(
                                                modifier = Modifier.fillMaxWidth(),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                            ) {
                                                Box(
                                                    modifier = Modifier.size(50.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primaryContainer),
                                                    contentAlignment = Alignment.Center,
                                                ) {
                                                    if (docPhoto != null) {
                                                        Image(
                                                            bitmap = docPhoto.asImageBitmap(),
                                                            contentDescription = doctor.name,
                                                            contentScale = ContentScale.Crop,
                                                            modifier = Modifier.fillMaxSize(),
                                                        )
                                                    } else {
                                                        Icon(Icons.Filled.Person, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                                                    }
                                                }
                                                Spacer(modifier = Modifier.weight(1f))
                                                RadioButton(selected = isSelectedDoc, onClick = { selectedDoctorId = doctor.id })
                                            }
                                            Text(
                                                text = strings.name(doctor.name),
                                                style = MaterialTheme.typography.titleMedium,
                                                fontWeight = FontWeight.Bold,
                                                maxLines = 2,
                                                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                                                modifier = Modifier.fillMaxWidth(),
                                            )
                                            Surface(
                                                color = if (doctor.isOwnerDoctor()) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant,
                                                shape = RoundedCornerShape(6.dp),
                                            ) {
                                                Text(
                                                    text = if (doctor.isOwnerDoctor()) "Doctor No. 1 • Primary Doctor" else doctor.displayDoctorNumberLabel(),
                                                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = TokenMonoFontFamily),
                                                    fontWeight = FontWeight.SemiBold,
                                                    color = if (doctor.isOwnerDoctor()) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                                                    maxLines = 1,
                                                    softWrap = false,
                                                    modifier = Modifier.padding(horizontal = 7.dp, vertical = 3.dp),
                                                )
                                            }
                                            Text(
                                                listOfNotNull(
                                                    doctor.designation.takeIf { it.isNotBlank() },
                                                    doctor.qualification.takeIf { it.isNotBlank() },
                                                    doctor.specialization.takeIf { it.isNotBlank() },
                                                ).joinToString(" · "),
                                                style = MaterialTheme.typography.bodySmall,
                                                fontWeight = FontWeight.Medium,
                                                modifier = Modifier.fillMaxWidth(),
                                            )
                                            Text(
                                                "${doctor.startTime}–${doctor.endTime} · " +
                                                    doctor.workingDays.sorted().joinToString(", ") { d -> listOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat").getOrElse(d) { "?" } },
                                                style = MaterialTheme.typography.labelSmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                modifier = Modifier.fillMaxWidth(),
                                            )
                                            if (doctor.description.isNotBlank()) {
                                                Text(doctor.description, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.fillMaxWidth())
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // STEP 2 — Doctor Live Status
            item(key = "step_2_live_status") {
                StepSectionHeader(title = strings.step2DoctorStatus)
                Spacer(modifier = Modifier.height(8.dp))
                DoctorLiveStatusCard(
                    clinic = selectedClinic,
                    dateEvaluation = dateEval,
                    strings = strings,
                    doctor = selectedDoctor,
                )
            }

            // STEP 3 — Choose Appointment Date (per-doctor date-specific availability)
            item(key = "step_3_choose_date") {
                StepSectionHeader(title = strings.step3ChooseDate)
                Spacer(modifier = Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    upcomingDates.forEach { dKey ->
                        val eval = QueueBusinessRules.evaluateDoctorDateAvailability(
                            clinic = selectedClinic,
                            doctor = selectedDoctor,
                            dateKey = dKey,
                            doctorPlansByDate = selectedDoctorPlansByDate,
                            clinicPlansByDate = clinicPlansByDate,
                        )
                        val isSelected = dKey == selectedDateKey
                        val statusColor = when {
                            eval.bookableByPatient -> StatusInTownDarkGreen
                            eval.status == AvailabilityStatus.HOSPITAL_CLOSED -> StatusWarningAmber
                            else -> StatusUnavailableRed
                        }
                        val statusTag = when {
                            eval.bookableByPatient -> "Open"
                            eval.status == AvailabilityStatus.OUT_OF_TOWN -> "Out"
                            eval.status == AvailabilityStatus.ON_LEAVE -> "Leave"
                            eval.status == AvailabilityStatus.UNAVAILABLE ||
                                eval.status == AvailabilityStatus.TEMPORARILY_UNAVAILABLE -> "Unavail"
                            else -> "Closed"
                        }
                        Surface(
                            shape = RoundedCornerShape(14.dp),
                            color = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surface,
                            border = BorderStroke(
                                width = if (isSelected) 2.dp else 1.dp,
                                color = if (isSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline.copy(alpha = 0.5f),
                            ),
                            modifier = Modifier
                                .clip(RoundedCornerShape(14.dp))
                                .clickable { onSelectDate(dKey) }
                                .testTag("date_tile_$dKey"),
                        ) {
                            Column(
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                            ) {
                                Text(
                                    text = QueueBusinessRules.formatShortDateDisplay(dKey),
                                    style = MaterialTheme.typography.labelLarge,
                                    color = if (isSelected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
                                )
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = statusTag,
                                    style = MaterialTheme.typography.labelSmall,
                                    fontWeight = FontWeight.Bold,
                                    color = if (isSelected) MaterialTheme.colorScheme.onPrimary else statusColor,
                                )
                            }
                        }
                    }
                }
            }

            if (lastBookingOutcome != null && lastBookingOutcome.appointment.clinicId == selectedClinic.id) {
                item(key = "step_8_9_confirmation") {
                    val liveAppt = myAppointments.firstOrNull { it.id == lastBookingOutcome.appointment.id }
                        ?: lastBookingOutcome.appointment
                    AppointmentConfirmationCard(
                        clinic = selectedClinic,
                        appointment = liveAppt,
                        reusedExisting = lastBookingOutcome.reusedExisting,
                        strings = strings,
                        onOpenUpi = { launchUpiApp(liveAppt.id) },
                        onNewPatientBooking = {
                            patientName = ""
                            upiOpenedForCurrentForm = false
                            formError = null
                            onStartNewFamilyBooking()
                        },
                    )
                }
            } else {
                // STEP 4 — Patient Details
                item(key = "step_4_patient_details") {
                    StepSectionHeader(title = strings.step4PatientDetails)
                    Spacer(modifier = Modifier.height(8.dp))
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
                    ) {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            OutlinedTextField(
                                value = patientName,
                                onValueChange = { patientName = it; formError = null },
                                label = { Text(strings.patientFullName) },
                                leadingIcon = { Icon(Icons.Filled.Person, contentDescription = null) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth().testTag("patient_name_input"),
                            )
                            OutlinedTextField(
                                value = mobileNumber,
                                onValueChange = { raw ->
                                    mobileNumber = raw.filter { it.isDigit() }.take(10)
                                    formError = null
                                },
                                label = { Text(strings.mobileNumberLabel) },
                                leadingIcon = { Icon(Icons.Filled.Phone, contentDescription = null) },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth().testTag("patient_mobile_input"),
                            )
                            OutlinedTextField(
                                value = villageOrTown,
                                onValueChange = { villageOrTown = it; formError = null },
                                label = { Text(strings.villageTownLabel) },
                                leadingIcon = { Icon(Icons.Filled.Place, contentDescription = null) },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth().testTag("patient_village_input"),
                            )
                            Text(strings.mobileOwnershipLabel, style = MaterialTheme.typography.titleSmall)
                            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                MobileOwnership.entries.forEach { option ->
                                    val label = if (option == MobileOwnership.PATIENT_OWN) {
                                        strings.patientsOwnMobile
                                    } else {
                                        strings.familyMembersMobile
                                    }
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .heightIn(min = 48.dp)
                                            .clip(RoundedCornerShape(10.dp))
                                            .clickable { mobileOwnership = option.name }
                                            .padding(horizontal = 4.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        RadioButton(
                                            selected = mobileOwnership == option.name,
                                            onClick = { mobileOwnership = option.name },
                                        )
                                        Text(text = label, style = MaterialTheme.typography.bodyLarge)
                                    }
                                }
                            }
                        }
                    }
                }

                // STEP 5 & 6 — Advance & UPI QR
                item(key = "step_5_6_upi") {
                    StepSectionHeader(title = strings.step5AdvancePayment)
                    Spacer(modifier = Modifier.height(8.dp))
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
                    ) {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Surface(
                                color = MaterialTheme.colorScheme.primaryContainer,
                                shape = RoundedCornerShape(14.dp),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(16.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    Row(
                                        modifier = Modifier.weight(1f),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    ) {
                                        Icon(Icons.Filled.AccountBalanceWallet, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                                        Text(
                                            strings.minimumAdvanceLabel,
                                            style = MaterialTheme.typography.titleSmall,
                                            color = MaterialTheme.colorScheme.onPrimaryContainer,
                                            modifier = Modifier.weight(1f),
                                        )
                                    }
                                    Text(
                                        text = "₹${selectedClinic.minAdvanceInr}",
                                        style = MaterialTheme.typography.headlineLarge.copy(fontFamily = TokenMonoFontFamily),
                                        color = MaterialTheme.colorScheme.primary,
                                        maxLines = 1,
                                        softWrap = false,
                                    )
                                }
                            }

                            HorizontalDivider()
                            Text(strings.step6UpiQrPayment, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, modifier = Modifier.fillMaxWidth())
                            Text(strings.upiTapInstruction, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.fillMaxWidth())

                            if (uploadedUpiQrBitmap != null) {
                                Image(
                                    bitmap = uploadedUpiQrBitmap.asImageBitmap(),
                                    contentDescription = "Clinic UPI payment QR",
                                    modifier = Modifier.size(196.dp).testTag("clinic_upi_qr_code"),
                                )
                            } else {
                                Text(
                                    "The clinic has not uploaded a UPI QR image yet. Use the Pay via UPI App button below or pay at reception.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.testTag("clinic_upi_qr_missing"),
                                )
                            }

                            Text(
                                text = "UPI ID: ${selectedClinic.upiId}",
                                style = MaterialTheme.typography.labelLarge.copy(fontFamily = TokenMonoFontFamily),
                            )

                            OutlinedButton(
                                onClick = { launchUpiApp() },
                                modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp).testTag("open_upi_app_button"),
                            ) {
                                Icon(Icons.Filled.OpenInNew, contentDescription = null)
                                Spacer(modifier = Modifier.width(8.dp))
                                Text("${strings.openUpiApp} (₹${selectedClinic.minAdvanceInr})")
                            }

                            Surface(color = StatusWarningContainer, shape = RoundedCornerShape(10.dp), modifier = Modifier.fillMaxWidth()) {
                                Text(
                                    text = strings.paymentSeparateNotice,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = StatusWarningAmber,
                                    modifier = Modifier.padding(10.dp),
                                )
                            }
                        }
                    }
                }

                // STEP 7 — Confirm Booking
                item(key = "step_7_confirm") {
                    StepSectionHeader(title = strings.step7ConfirmBooking)
                    Spacer(modifier = Modifier.height(8.dp))
                    if (formError != null) {
                        Surface(color = StatusUnavailableContainer, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
                            Text(
                                text = formError.orEmpty(),
                                style = MaterialTheme.typography.bodyMedium,
                                color = StatusUnavailableRed,
                                modifier = Modifier.padding(12.dp),
                            )
                        }
                        Spacer(modifier = Modifier.height(8.dp))
                    }
                    Button(
                        onClick = {
                            when {
                                selectedDoctor == null -> formError = "Please choose an active doctor."
                                !dateEval.bookableByPatient -> {
                                    formError = when (dateEval.status) {
                                        AvailabilityStatus.OUT_OF_TOWN -> strings.outOfTownForDateWarning
                                        AvailabilityStatus.HOSPITAL_CLOSED -> strings.sundayClosedNotice
                                        else -> strings.doctorUnavailableForDateWarning
                                    }
                                }
                                !QueueBusinessRules.isValidPatientName(patientName) -> formError = "Please enter patient full name (at least 2 characters)."
                                !QueueBusinessRules.isValidIndianMobile(mobileNumber) -> formError = "Please enter a valid 10-digit Indian mobile number starting with 6-9."
                                !QueueBusinessRules.isValidVillageOrTown(villageOrTown) -> formError = "Please enter village, town, or place."
                                else -> {
                                    formError = null
                                    onConfirmBooking(
                                        selectedClinic,
                                        selectedDoctor,
                                        selectedDateKey,
                                        patientName,
                                        mobileNumber,
                                        villageOrTown,
                                        MobileOwnership.safeParse(mobileOwnership),
                                        upiOpenedForCurrentForm,
                                    )
                                }
                            }
                        },
                        enabled = !isBusy && selectedDoctor != null && !doctorDirectoryLoading && doctorDirectoryError == null && dateEval.bookableByPatient,
                        modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp).testTag("confirm_booking_button"),
                        shape = RoundedCornerShape(16.dp),
                    ) {
                        if (isBusy) {
                            CircularProgressIndicator(modifier = Modifier.size(22.dp), color = MaterialTheme.colorScheme.onPrimary, strokeWidth = 2.5.dp)
                        } else {
                            Icon(Icons.Filled.CheckCircle, contentDescription = null)
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(strings.confirmBookingBtn, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }

            // STEP 10 — My Bookings
            item(key = "step_10_live_queue_header") {
                Spacer(modifier = Modifier.height(6.dp))
                StepSectionHeader(title = strings.step10LiveQueue)
            }

            if (myAppointments.isEmpty()) {
                item(key = "my_bookings_empty") {
                    Card(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                        Text(
                            text = "Your confirmed bookings for ${selectedClinic.clinicName} will appear here with real-time queue status.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(16.dp),
                        )
                    }
                }
            } else {
                items(myAppointments, key = { it.id }) { appt ->
                    PatientBookingHistoryCard(
                        appointment = appt,
                        doctorForAppt = doctors.firstOrNull { it.id == appt.doctorId },
                        strings = strings,
                        onCancel = { onCancelBooking(selectedClinic.id, appt.id) },
                    )
                }
            }

            item { Spacer(modifier = Modifier.height(16.dp)) }
        }
    }
}

@Composable
private fun StepSectionHeader(title: String) {
    Text(
        text = title,
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.Bold,
        color = MaterialTheme.colorScheme.primary,
    )
}

@Composable
private fun AppointmentConfirmationCard(
    clinic: Clinic,
    appointment: Appointment,
    reusedExisting: Boolean,
    strings: LocalizedStrings,
    onOpenUpi: () -> Unit,
    onNewPatientBooking: () -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth().testTag("appointment_confirmation_card"),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(2.dp, StatusInTownDarkGreen),
        elevation = CardDefaults.cardElevation(defaultElevation = 4.dp),
    ) {
        Column(
            modifier = Modifier.padding(20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Surface(color = StatusInTownContainer, shape = RoundedCornerShape(20.dp)) {
                Row(
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(Icons.Filled.CheckCircle, contentDescription = null, tint = StatusInTownDarkGreen, modifier = Modifier.size(18.dp))
                    Text(
                        text = if (reusedExisting) strings.duplicateReusedNotice else strings.step8ConfirmationTitle,
                        style = MaterialTheme.typography.labelLarge,
                        color = StatusInTownDarkGreen,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }

            Text(strings.queueNumberLabel, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(
                text = appointment.queueLabel(),
                style = MaterialTheme.typography.displayLarge.copy(fontFamily = TokenMonoFontFamily),
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.testTag("confirmed_queue_number"),
            )

            ScannableQrCode(
                payload = appointment.bookingRef,
                contentDesc = "Appointment QR code ${appointment.bookingRef}",
                size = 180.dp,
                modifier = Modifier.testTag("appointment_qr_code"),
            )

            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(Icons.Filled.QrCode2, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(18.dp))
                Text("${strings.bookingRefLabel}: ${appointment.bookingRef}", style = MaterialTheme.typography.titleSmall.copy(fontFamily = TokenMonoFontFamily))
            }

            HorizontalDivider()

            Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                InfoRow("Clinic", clinic.clinicName)
                InfoRow("Doctor", strings.name(appointment.doctorName.ifBlank { clinic.doctorName }))
                if (appointment.doctorSpecialization.isNotBlank()) InfoRow("Speciality", appointment.doctorSpecialization)
                InfoRow("Patient", strings.name(appointment.patientName))
                InfoRow("Date", appointment.operatingDate)
                InfoRow("Village / Town", appointment.villageOrTown)
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text(strings.paymentStatusLabel, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    PaymentStatusChip(status = appointment.paymentStatusEnum(), strings = strings)
                }
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("Queue Status", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    QueueStatusChip(status = appointment.queueStatusEnum(), strings = strings)
                }
            }

            Text(strings.showQrAtClinicInstruction, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)

            if (appointment.paymentStatusEnum() == com.example.domain.PaymentStatus.PENDING) {
                OutlinedButton(onClick = onOpenUpi, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
                    Icon(Icons.Filled.OpenInNew, contentDescription = null)
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("${strings.openUpiApp} (₹${appointment.advanceAmountInr})")
                }
            }

            Button(
                onClick = onNewPatientBooking,
                colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.secondary, contentColor = MaterialTheme.colorScheme.onSecondary),
                modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp).testTag("new_patient_booking_button"),
                shape = RoundedCornerShape(14.dp),
            ) {
                Icon(Icons.Filled.GroupAdd, contentDescription = null)
                Spacer(modifier = Modifier.width(8.dp))
                Text(strings.step9NewFamilyBooking, fontWeight = FontWeight.Bold)
            }
        }
    }
}

@Composable
private fun PatientBookingHistoryCard(
    appointment: Appointment,
    doctorForAppt: DoctorProfile?,
    strings: LocalizedStrings,
    onCancel: () -> Unit,
) {
    val isInChamber = doctorForAppt?.currentAppointmentId == appointment.id ||
        appointment.queueStatusEnum() == QueueStatus.IN_CONSULTATION
    Card(
        modifier = Modifier.fillMaxWidth().testTag("my_booking_card_${appointment.id}"),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = if (isInChamber) BorderStroke(2.dp, MaterialTheme.colorScheme.primary) else null,
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                QueueTokenPill(queueLabel = appointment.queueLabel(), isActive = isInChamber)
                QueueStatusChip(status = appointment.queueStatusEnum(), strings = strings)
            }
            Text("${strings.name(appointment.patientName)} • ${appointment.operatingDate}", style = MaterialTheme.typography.titleMedium)
            Text(
                text = "Doctor: ${strings.name(appointment.doctorName.ifBlank { "Historical / not recorded" })}${appointment.doctorSpecialization.takeIf { it.isNotBlank() }?.let { " · $it" }.orEmpty()}",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text("${appointment.bookingRef} • ${appointment.villageOrTown}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)

            if (appointment.lastVoiceAlertAt != null) {
                val context = LocalContext.current
                Surface(
                    color = MaterialTheme.colorScheme.primaryContainer,
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                "🔔 ನಿಮ್ಮ ಸರದಿ ಬಂದಿದೆ, ದಯವಿಟ್ಟು ಸಿದ್ಧರಾಗಿ!",
                                fontWeight = FontWeight.Bold,
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onPrimaryContainer
                            )
                            Text(
                                "Your turn is approaching next! Please get ready near the consultation room.",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.85f)
                            )
                        }
                        IconButton(onClick = {
                            KannadaVoiceAlertHelper.playReadinessAlert(context, "ನಿಮ್ಮ ಸರದಿ ಬಂದಿದೆ, ದಯವಿಟ್ಟು ಸಿದ್ಧರಾಗಿ.", forceEvenIfSilent = true)
                        }) {
                            Icon(Icons.Filled.VolumeUp, contentDescription = "Play voice alert", tint = MaterialTheme.colorScheme.primary)
                        }
                    }
                }
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                PaymentStatusChip(status = appointment.paymentStatusEnum(), strings = strings)
                if (appointment.queueStatusEnum() == QueueStatus.WAITING) {
                    TextButton(onClick = onCancel) { Text("Cancel", color = StatusUnavailableRed) }
                }
            }
        }
    }
}

@Composable
private fun InfoRow(label: String, value: String) {
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        Text(label, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
    }
}
