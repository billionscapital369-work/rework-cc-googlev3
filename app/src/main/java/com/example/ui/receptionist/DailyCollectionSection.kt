package com.example.ui.receptionist

import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PictureAsPdf
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.domain.Appointment
import com.example.domain.Clinic
import com.example.domain.DailyCollectionSummary
import com.example.domain.DoctorProfile
import com.example.domain.PaymentStatus
import com.example.localization.LocalizedStrings
import com.example.ui.components.PaymentStatusChip
import com.example.ui.theme.StatusInTownDarkGreen
import com.example.ui.theme.TokenMonoFontFamily
import com.example.util.DailyCollectionPdfExporter
import com.example.util.PdfExportResult
import kotlinx.coroutines.launch

@Composable
internal fun DailyCollectionSummaryCard(
    clinic: Clinic,
    selectedDateKey: String,
    doctorFilter: String,
    doctors: List<DoctorProfile>,
    collectionSummary: DailyCollectionSummary,
    currentUserEmail: String,
    currentUserId: String,
    isBusy: Boolean,
    strings: LocalizedStrings,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var exportingPdf by remember { mutableStateOf(false) }
    var lastPdfResult by remember(clinic.id, selectedDateKey, doctorFilter) { mutableStateOf<PdfExportResult?>(null) }

    val filterLabel = when (doctorFilter) {
        "ALL" -> "All Doctors"
        "UNASSIGNED" -> "Historical / Unassigned"
        else -> doctors.firstOrNull { it.id == doctorFilter }?.name ?: doctorFilter
    }
    Card(
        modifier = Modifier.fillMaxWidth().testTag("daily_collection_summary_card"),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("Daily Collection Summary ($selectedDateKey)", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            Text("Filter: $filterLabel", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)

            Surface(color = MaterialTheme.colorScheme.primaryContainer, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        "Net Verified Collected",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        "₹${collectionSummary.netVerifiedInr}",
                        style = MaterialTheme.typography.headlineMedium.copy(fontFamily = TokenMonoFontFamily),
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.primary,
                        maxLines = 1,
                        softWrap = false,
                    )
                }
            }

            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ReceptionMetric("Cash (${collectionSummary.verifiedCashCount})", "₹${collectionSummary.verifiedCashInr}", Modifier.weight(1f))
                ReceptionMetric("UPI (${collectionSummary.verifiedUpiCount})", "₹${collectionSummary.verifiedUpiInr}", Modifier.weight(1f))
            }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ReceptionMetric("Other (${collectionSummary.verifiedOtherCount})", "₹${collectionSummary.verifiedOtherInr}", Modifier.weight(1f))
                Spacer(modifier = Modifier.weight(1f))
            }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ReceptionMetric("Pending (${collectionSummary.pendingCount})", "₹${collectionSummary.pendingExpectedInr}", Modifier.weight(1f))
                ReceptionMetric("Refunded (${collectionSummary.refundedCount})", "₹${collectionSummary.refundedInr}", Modifier.weight(1f))
            }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ReceptionMetric("Not Rcvd", "${collectionSummary.notReceivedCount}", Modifier.weight(1f))
                Spacer(modifier = Modifier.weight(1f))
            }

            Text(
                "Only VERIFIED payments count toward collected totals. Pending, Initiated, Not Received, Refunded, and Reversed amounts are shown separately.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(
                    enabled = !exportingPdf && !isBusy,
                    onClick = {
                        scope.launch {
                            exportingPdf = true
                            val res = DailyCollectionPdfExporter.saveLocalPdf(
                                context = context,
                                clinic = clinic,
                                operatingDate = selectedDateKey,
                                doctorFilterLabel = filterLabel,
                                summary = collectionSummary,
                                generatedByLabel = currentUserEmail.ifBlank { currentUserId },
                            )
                            exportingPdf = false
                            res.onSuccess { exported ->
                                lastPdfResult = exported
                                Toast.makeText(context, exported.savedLocationLabel, Toast.LENGTH_LONG).show()
                            }.onFailure { err ->
                                Toast.makeText(context, err.message ?: "PDF export failed.", Toast.LENGTH_LONG).show()
                            }
                        }
                    },
                    modifier = Modifier.weight(1f).heightIn(min = 48.dp).testTag("save_daily_collection_pdf_button"),
                ) {
                    Icon(Icons.Filled.PictureAsPdf, contentDescription = null)
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(if (exportingPdf) "Saving…" else strings.exportPdfBtn)
                }
                OutlinedButton(
                    enabled = !exportingPdf && !isBusy,
                    onClick = {
                        val existing = lastPdfResult
                        if (existing != null) {
                            DailyCollectionPdfExporter.sharePdf(context, existing)
                        } else {
                            scope.launch {
                                exportingPdf = true
                                val res = DailyCollectionPdfExporter.saveLocalPdf(
                                    context = context,
                                    clinic = clinic,
                                    operatingDate = selectedDateKey,
                                    doctorFilterLabel = filterLabel,
                                    summary = collectionSummary,
                                    generatedByLabel = currentUserEmail.ifBlank { currentUserId },
                                )
                                exportingPdf = false
                                res.onSuccess { exported ->
                                    lastPdfResult = exported
                                    DailyCollectionPdfExporter.sharePdf(context, exported)
                                }.onFailure { err ->
                                    Toast.makeText(context, err.message ?: "PDF export failed.", Toast.LENGTH_LONG).show()
                                }
                            }
                        }
                    },
                    modifier = Modifier.weight(1f).heightIn(min = 48.dp).testTag("share_daily_collection_pdf_button"),
                ) {
                    Icon(Icons.Filled.Share, contentDescription = null)
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(strings.sharePdfBtn)
                }
            }
            lastPdfResult?.let { exported ->
                Text(exported.savedLocationLabel, style = MaterialTheme.typography.bodySmall, color = StatusInTownDarkGreen, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
internal fun DoctorCollectionBreakdownCard(summary: DailyCollectionSummary) {
    Card(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Doctor-wise Collection Breakdown", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            summary.doctorBreakdowns.forEach { row ->
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(row.doctorName, fontWeight = FontWeight.Bold)
                        Text("₹${row.netCollectedInr}", fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.primary)
                    }
                    Text(
                        "Visits ${row.totalAppointments} (${row.completedCount} done) · Cash ₹${row.verifiedCashInr} · UPI ₹${row.verifiedUpiInr}" +
                            (if (row.refundedInr > 0L) " · Refunded ₹${row.refundedInr}" else ""),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                HorizontalDivider()
            }
        }
    }
}

@Composable
internal fun CollectionLedgerRowCard(appt: Appointment, strings: LocalizedStrings) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(12.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text("${appt.queueLabel()} • ${appt.patientName}", fontWeight = FontWeight.SemiBold)
                Text(
                    "${appt.doctorName.ifBlank { "Unassigned" }} · ${appt.sourceEnum().name} · ${appt.bookingRef}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (appt.paymentReference.isNotBlank()) {
                    Text("Ref: ${appt.paymentReference}", style = MaterialTheme.typography.labelSmall)
                }
            }
            Column(
                modifier = Modifier.widthIn(min = 112.dp),
                horizontalAlignment = Alignment.End,
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                PaymentStatusChip(status = appt.paymentStatusEnum(), strings = strings)
                val displayAmt = when {
                    appt.paymentStatusEnum() == PaymentStatus.VERIFIED -> "${appt.paymentMethodEnum().name} ₹${appt.paidAmountInr}"
                    appt.paymentStatusEnum().isRefundedOrReversed() -> "-₹${if (appt.refundedAmountInr > 0L) appt.refundedAmountInr else appt.paidAmountInr}"
                    else -> "Exp ₹${appt.advanceAmountInr}"
                }
                Text(displayAmt, style = MaterialTheme.typography.labelLarge.copy(fontFamily = TokenMonoFontFamily))
            }
        }
    }
}
