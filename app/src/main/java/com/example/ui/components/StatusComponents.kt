package com.example.ui.components

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AddBusiness
import androidx.compose.material.icons.filled.EventBusy
import androidx.compose.material.icons.filled.LocalHospital
import androidx.compose.material.icons.filled.MedicalServices
import androidx.compose.material.icons.filled.PauseCircle
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.domain.AppLanguage
import com.example.domain.AvailabilityStatus
import com.example.domain.Clinic
import com.example.domain.ConsultationStatus
import com.example.domain.DateAvailabilityEvaluation
import com.example.domain.DoctorLocationStatus
import com.example.domain.DoctorProfile
import com.example.domain.PaymentStatus
import com.example.domain.QueueStatus
import com.example.localization.LocalizedStrings
import com.example.ui.theme.StatusConsultationActive
import com.example.ui.theme.StatusConsultationContainer
import com.example.ui.theme.StatusInTownContainer
import com.example.ui.theme.StatusInTownDarkGreen
import com.example.ui.theme.StatusNeutralContainer
import com.example.ui.theme.StatusNeutralSlate
import com.example.ui.theme.StatusUnavailableContainer
import com.example.ui.theme.StatusUnavailableRed
import com.example.ui.theme.StatusWarningAmber
import com.example.ui.theme.StatusWarningContainer
import com.example.ui.theme.TokenMonoFontFamily

@Composable
fun LanguageSwitcherRow(
    selected: AppLanguage,
    onSelect: (AppLanguage) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(24.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .padding(3.dp),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        AppLanguage.entries.forEach { lang ->
            val isSelected = lang == selected
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(20.dp))
                    .background(if (isSelected) MaterialTheme.colorScheme.primary else Color.Transparent)
                    .clickable { onSelect(lang) }
                    .padding(horizontal = 10.dp, vertical = 6.dp)
                    .testTag("lang_${lang.name.lowercase()}"),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = lang.shortLabel,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Medium,
                    color = if (isSelected) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

/**
 * Dark green, visibly blinking status indicator specifically for Doctor In Town / Available.
 * Never uses red for positive availability.
 */
@Composable
fun BlinkingInTownIndicator(
    modifier: Modifier = Modifier,
) {
    val transition = rememberInfiniteTransition(label = "in_town_blink")
    val pulseAlpha by transition.animateFloat(
        initialValue = 1f,
        targetValue = 0.2f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 750),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "in_town_alpha",
    )
    Box(
        modifier = modifier.size(16.dp),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .size(16.dp)
                .alpha(pulseAlpha * 0.35f)
                .clip(CircleShape)
                .background(StatusInTownDarkGreen)
        )
        Box(
            modifier = Modifier
                .size(10.dp)
                .alpha(pulseAlpha)
                .clip(CircleShape)
                .background(StatusInTownDarkGreen)
        )
    }
}

@Composable
fun DoctorLiveStatusCard(
    clinic: Clinic,
    dateEvaluation: DateAvailabilityEvaluation,
    strings: LocalizedStrings,
    modifier: Modifier = Modifier,
    doctor: DoctorProfile? = null,
) {
    val locationStatus = doctor?.locationEnum() ?: clinic.locationEnum()
    val consultationStatus = doctor?.consultationEnum() ?: clinic.consultationEnum()
    val currentQueueNumber = doctor?.currentQueueNumber ?: clinic.currentQueueNumber
    val extendedHoursNote = doctor?.extendedHoursNote?.takeIf { it.isNotBlank() } ?: clinic.extendedHoursNote

    val (locBg, locFg, locLabel, isBookableToday) = when (locationStatus) {
        DoctorLocationStatus.IN_CLINIC -> Quad(StatusInTownContainer, StatusInTownDarkGreen, strings.doctorInClinic, true)
        DoctorLocationStatus.IN_TOWN -> Quad(StatusInTownContainer, StatusInTownDarkGreen, strings.doctorInTown, true)
        DoctorLocationStatus.AVAILABLE_FOR_BOOKINGS -> Quad(StatusInTownContainer, StatusInTownDarkGreen, strings.doctorAvailableForBookings, true)
        DoctorLocationStatus.OUT_OF_TOWN -> Quad(StatusUnavailableContainer, StatusUnavailableRed, strings.doctorOutOfTown, false)
        DoctorLocationStatus.UNAVAILABLE -> Quad(StatusUnavailableContainer, StatusUnavailableRed, strings.doctorUnavailable, false)
        DoctorLocationStatus.ON_LEAVE -> Quad(StatusWarningContainer, StatusWarningAmber, strings.doctorOnLeave, false)
        DoctorLocationStatus.TEMPORARILY_UNAVAILABLE -> Quad(StatusWarningContainer, StatusWarningAmber, strings.doctorTemporarilyUnavailable, false)
        DoctorLocationStatus.NOT_UPDATED -> Quad(StatusNeutralContainer, StatusNeutralSlate, strings.availabilityNotUpdated, false)
    }

    val (consultBg, consultFg, consultText) = when (consultationStatus) {
        ConsultationStatus.IN_PROGRESS -> {
            val label = if (currentQueueNumber > 0L) {
                strings.consultationInProgressWithChamber(currentQueueNumber)
            } else {
                strings.consultationInProgressNoPatient
            }
            Triple(StatusConsultationContainer, StatusConsultationActive, label)
        }
        ConsultationStatus.NOT_STARTED -> Triple(StatusNeutralContainer, StatusNeutralSlate, strings.consultationNotStarted)
        ConsultationStatus.PAUSED -> Triple(StatusWarningContainer, StatusWarningAmber, strings.consultationPaused)
        ConsultationStatus.FINISHED -> Triple(StatusNeutralContainer, StatusNeutralSlate, strings.consultationFinished)
    }

    Card(
        modifier = modifier.fillMaxWidth().testTag("doctor_live_status_card"),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (doctor != null) {
                Text(
                    text = "${doctor.name} (${doctor.displayCode()})",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }

            // Concept 1: Today's Live Doctor Location / Status
            Surface(
                color = locBg,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (isBookableToday) {
                        BlinkingInTownIndicator()
                    } else {
                        Icon(
                            imageVector = Icons.Filled.EventBusy,
                            contentDescription = locLabel,
                            tint = locFg,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                    Text(
                        text = locLabel,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                        color = locFg,
                        modifier = Modifier.weight(1f),
                    )
                }
            }

            // Concept 2: Authoritative Live Consultation Status + Chamber Queue Number
            Surface(
                color = consultBg,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    val icon = when (consultationStatus) {
                        ConsultationStatus.IN_PROGRESS -> Icons.Filled.MedicalServices
                        ConsultationStatus.PAUSED -> Icons.Filled.PauseCircle
                        ConsultationStatus.NOT_STARTED, ConsultationStatus.FINISHED -> Icons.Filled.Schedule
                    }
                    Icon(
                        imageVector = icon,
                        contentDescription = consultText,
                        tint = consultFg,
                        modifier = Modifier.size(20.dp),
                    )
                    Text(
                        text = consultText,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                        color = consultFg,
                        modifier = Modifier.weight(1f).testTag("live_consultation_banner_text"),
                    )
                }
            }

            if (extendedHoursNote.isNotBlank()) {
                Text(
                    text = extendedHoursNote,
                    style = MaterialTheme.typography.bodyMedium,
                    color = StatusWarningAmber,
                    fontWeight = FontWeight.Medium,
                )
            }

            // Selected date warning/status banner (never uses generic today status for future dates)
            when (dateEvaluation.status) {
                AvailabilityStatus.OUT_OF_TOWN,
                AvailabilityStatus.ON_LEAVE,
                AvailabilityStatus.UNAVAILABLE,
                AvailabilityStatus.TEMPORARILY_UNAVAILABLE -> {
                    Surface(
                        color = StatusUnavailableContainer,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.fillMaxWidth().testTag("date_unavailable_banner"),
                    ) {
                        Column(
                            modifier = Modifier.padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Text(
                                text = when (dateEvaluation.status) {
                                    AvailabilityStatus.OUT_OF_TOWN -> strings.outOfTownForDateWarning
                                    AvailabilityStatus.ON_LEAVE -> "${strings.doctorOnLeave} (${dateEvaluation.dateKey})"
                                    else -> strings.doctorUnavailableForDateWarning
                                },
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.Bold,
                                color = StatusUnavailableRed,
                            )
                            if (dateEvaluation.returnDate.isNotBlank()) {
                                Text(
                                    text = strings.doctorExpectedBackOn(dateEvaluation.returnDate),
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    color = StatusUnavailableRed,
                                )
                            }
                            if (dateEvaluation.note.isNotBlank()) {
                                Text(
                                    text = dateEvaluation.note,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
                AvailabilityStatus.HOSPITAL_CLOSED -> {
                    Surface(
                        color = StatusWarningContainer,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = if (dateEvaluation.isSunday) strings.sundayClosedNotice else strings.hospitalClosed,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                            color = StatusWarningAmber,
                            modifier = Modifier.padding(14.dp),
                        )
                    }
                }
                AvailabilityStatus.IN_CLINIC,
                AvailabilityStatus.IN_TOWN,
                AvailabilityStatus.AVAILABLE_FOR_BOOKINGS -> Unit
            }
        }
    }
}

@Composable
fun QueueTokenPill(
    queueLabel: String,
    isActive: Boolean = false,
    modifier: Modifier = Modifier,
) {
    Surface(
        color = if (isActive) StatusConsultationActive else MaterialTheme.colorScheme.primaryContainer,
        shape = RoundedCornerShape(12.dp),
        modifier = modifier,
    ) {
        Text(
            text = queueLabel,
            style = MaterialTheme.typography.titleLarge.copy(fontFamily = TokenMonoFontFamily),
            fontWeight = FontWeight.Bold,
            color = if (isActive) Color.White else MaterialTheme.colorScheme.onPrimaryContainer,
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp),
        )
    }
}

@Composable
fun QueueStatusChip(
    status: QueueStatus,
    strings: LocalizedStrings,
    modifier: Modifier = Modifier,
) {
    val (bg, fg, label) = when (status) {
        QueueStatus.WAITING -> Triple(StatusNeutralContainer, StatusNeutralSlate, strings.statusWaiting)
        QueueStatus.IN_CONSULTATION -> Triple(StatusConsultationContainer, StatusConsultationActive, strings.statusInConsultation)
        QueueStatus.COMPLETED -> Triple(StatusInTownContainer, StatusInTownDarkGreen, strings.statusCompleted)
        QueueStatus.ABSENT -> Triple(StatusWarningContainer, StatusWarningAmber, strings.statusAbsent)
        QueueStatus.CANCELLED -> Triple(StatusUnavailableContainer, StatusUnavailableRed, strings.statusCancelled)
    }
    Surface(color = bg, shape = RoundedCornerShape(8.dp), modifier = modifier) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            color = fg,
            maxLines = 1,
            softWrap = false,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
        )
    }
}

@Composable
fun PaymentStatusChip(
    status: PaymentStatus,
    strings: LocalizedStrings,
    modifier: Modifier = Modifier,
) {
    val (bg, fg, label) = when (status) {
        PaymentStatus.VERIFIED -> Triple(StatusInTownContainer, StatusInTownDarkGreen, strings.payVerified)
        PaymentStatus.INITIATED -> Triple(StatusWarningContainer, StatusWarningAmber, strings.payInitiated)
        PaymentStatus.PENDING -> Triple(StatusNeutralContainer, StatusNeutralSlate, strings.payPending)
        PaymentStatus.NOT_RECEIVED -> Triple(StatusUnavailableContainer, StatusUnavailableRed, strings.payNotReceived)
        PaymentStatus.REFUNDED -> Triple(StatusWarningContainer, StatusWarningAmber, strings.payRefunded)
        PaymentStatus.REVERSED -> Triple(StatusUnavailableContainer, StatusUnavailableRed, strings.payReversed)
    }
    Surface(color = bg, shape = RoundedCornerShape(8.dp), modifier = modifier) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            if (status == PaymentStatus.VERIFIED) {
                Icon(
                    imageVector = Icons.Filled.Verified,
                    contentDescription = label,
                    tint = fg,
                    modifier = Modifier.size(14.dp),
                )
            }
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = fg,
                maxLines = 1,
                softWrap = false,
                modifier = Modifier.weight(1f),
            )
        }
    }
}

@Composable
fun EmptyNoClinicCard(
    strings: LocalizedStrings,
    onGoToAdmin: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Card(
        modifier = modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
    ) {
        Column(
            modifier = Modifier.padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(64.dp)
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.primaryContainer),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.Filled.LocalHospital,
                    contentDescription = strings.noClinicsYetTitle,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(34.dp),
                )
            }
            Text(
                text = strings.noClinicsYetTitle,
                style = MaterialTheme.typography.headlineMedium,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                text = strings.noClinicsYetBody,
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(modifier = Modifier.height(4.dp))
            Button(
                onClick = onGoToAdmin,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 52.dp)
                    .testTag("register_first_clinic_button"),
            ) {
                Icon(Icons.Filled.AddBusiness, contentDescription = null)
                Spacer(modifier = Modifier.width(8.dp))
                Text(strings.registerFirstClinicBtn)
            }
        }
    }
}

private data class Quad<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)
