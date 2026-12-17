package com.example.util

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.FileProvider
import com.example.domain.Clinic
import com.example.domain.DailyCollectionSummary
import com.example.domain.PaymentStatus
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

data class PdfExportResult(
    val uri: Uri,
    val fileName: String,
    val savedLocationLabel: String,
    val mimeType: String = "application/pdf",
)

data class DailyCollectionReportData(
    val clinicTitle: String,
    val clinicMeta: String,
    val subtitleLine: String,
    val preparedByLine: String,
    val netCollectedLine: String,
    val verifiedModesLine: String,
    val pendingLine: String,
    val refundAndVisitsLine: String,
)

object DailyCollectionPdfExporter {
    private const val PAGE_WIDTH = 595
    private const val PAGE_HEIGHT = 842
    private const val MARGIN = 36f
    private const val CONTENT_WIDTH = PAGE_WIDTH - (MARGIN * 2f)

    fun buildFileName(
        clinic: Clinic,
        operatingDate: String,
        suffixMillis: Long = System.currentTimeMillis(),
    ): String {
        val safeClinicSlug = clinic.clinicName
            .lowercase(Locale.US)
            .replace(Regex("[^a-z0-9]+"), "-")
            .trim('-')
            .ifBlank { "clinic" }
        return "${safeClinicSlug}_collection_${operatingDate}_${suffixMillis % 10000}.pdf"
    }

    fun buildReportData(
        clinic: Clinic,
        operatingDate: String,
        doctorFilterLabel: String,
        summary: DailyCollectionSummary,
        generatedByLabel: String,
        generatedAtMillis: Long = System.currentTimeMillis(),
    ): DailyCollectionReportData {
        val clinicTitle = clinic.clinicName.ifBlank { "Clinic" }
        val clinicMeta = listOfNotNull(
            clinic.address.takeIf { it.isNotBlank() },
            clinic.townOrCity.takeIf { it.isNotBlank() },
            clinic.contactNumber.takeIf { it.isNotBlank() }?.let { "Ph: $it" },
        ).joinToString(" · ")
        val stampFormat = SimpleDateFormat("dd MMM yyyy, hh:mm a", Locale.getDefault()).apply {
            timeZone = TimeZone.getTimeZone("Asia/Kolkata")
        }
        return DailyCollectionReportData(
            clinicTitle = clinicTitle,
            clinicMeta = clinicMeta,
            subtitleLine = "Daily Collection Report · Date: $operatingDate · Filter: $doctorFilterLabel",
            preparedByLine = "Prepared by: ${generatedByLabel.ifBlank { "Clinic Staff" }} · Generated: ${stampFormat.format(Date(generatedAtMillis))} IST",
            netCollectedLine = "Net Verified Collected: INR ${summary.netVerifiedInr}",
            verifiedModesLine = "Cash Verified: INR ${summary.verifiedCashInr} (${summary.verifiedCashCount})   |   UPI Verified: INR ${summary.verifiedUpiInr} (${summary.verifiedUpiCount})   |   Other: INR ${summary.verifiedOtherInr} (${summary.verifiedOtherCount})",
            pendingLine = "Pending / Initiated (Excluded from Collected): INR ${summary.pendingExpectedInr} (${summary.pendingCount})   |   Not Received: ${summary.notReceivedCount}",
            refundAndVisitsLine = "Refunded / Reversed: INR ${summary.refundedInr} (${summary.refundedCount})   |   Total Visits: ${summary.totalAppointments} (Completed ${summary.completedCount}, Cancelled ${summary.cancelledCount})",
        )
    }

    fun buildPdfBytes(
        clinic: Clinic,
        operatingDate: String,
        doctorFilterLabel: String,
        summary: DailyCollectionSummary,
        generatedByLabel: String,
        generatedAtMillis: Long = System.currentTimeMillis(),
    ): ByteArray {
        val reportData = buildReportData(
            clinic = clinic,
            operatingDate = operatingDate,
            doctorFilterLabel = doctorFilterLabel,
            summary = summary,
            generatedByLabel = generatedByLabel,
            generatedAtMillis = generatedAtMillis,
        )
        val doc = PdfDocument()
        try {
            val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.rgb(18, 42, 68)
                textSize = 15f
                typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            }
            val headingPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.rgb(18, 42, 68)
                textSize = 11.5f
                typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            }
            val bodyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.rgb(40, 44, 52)
                textSize = 9.5f
                typeface = Typeface.create(Typeface.DEFAULT, Typeface.NORMAL)
            }
            val mutedPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.rgb(100, 108, 120)
                textSize = 8.5f
                typeface = Typeface.create(Typeface.DEFAULT, Typeface.NORMAL)
            }
            val boldBodyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.rgb(25, 32, 42)
                textSize = 9.5f
                typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            }
            val dividerPaint = Paint().apply {
                color = Color.rgb(212, 220, 230)
                strokeWidth = 1f
            }
            val headerFillPaint = Paint().apply {
                color = Color.rgb(240, 245, 251)
            }

            var pageNumber = 1
            var page = doc.startPage(PdfDocument.PageInfo.Builder(PAGE_WIDTH, PAGE_HEIGHT, pageNumber).create())
            var canvas: Canvas = page.canvas
            var y = MARGIN

            fun drawFooter(targetCanvas: Canvas, pNum: Int) {
                targetCanvas.drawLine(MARGIN, PAGE_HEIGHT - 34f, PAGE_WIDTH - MARGIN, PAGE_HEIGHT - 34f, dividerPaint)
                targetCanvas.drawText(
                    "Generated locally on device · ClinicQueue · Page $pNum",
                    MARGIN,
                    PAGE_HEIGHT - 20f,
                    mutedPaint,
                )
            }

            fun startNextPage(): Float {
                drawFooter(canvas, pageNumber)
                doc.finishPage(page)
                pageNumber += 1
                page = doc.startPage(PdfDocument.PageInfo.Builder(PAGE_WIDTH, PAGE_HEIGHT, pageNumber).create())
                canvas = page.canvas
                canvas.drawText(
                    "${reportData.clinicTitle} — Daily Collection Report ($operatingDate)",
                    MARGIN,
                    MARGIN + 10f,
                    mutedPaint,
                )
                canvas.drawLine(MARGIN, MARGIN + 16f, PAGE_WIDTH - MARGIN, MARGIN + 16f, dividerPaint)
                return MARGIN + 30f
            }

            fun ensureSpace(neededHeight: Float) {
                if (y + neededHeight > PAGE_HEIGHT - 46f) {
                    y = startNextPage()
                }
            }

            // Clinic header banner with optional logo
            val logoBitmap = ImageEncodingHelper.decodeBase64ImageBitmap(clinic.logoImageData)
            var headerTextLeft = MARGIN
            if (logoBitmap != null) {
                val destSize = 44
                val destRect = Rect(
                    MARGIN.toInt(),
                    y.toInt(),
                    MARGIN.toInt() + destSize,
                    y.toInt() + destSize,
                )
                canvas.drawBitmap(logoBitmap, null, destRect, null)
                headerTextLeft += destSize + 12f
            }

            canvas.drawText(reportData.clinicTitle, headerTextLeft, y + 14f, titlePaint)
            if (reportData.clinicMeta.isNotBlank()) {
                canvas.drawText(ellipsize(reportData.clinicMeta, 78), headerTextLeft, y + 28f, mutedPaint)
            }
            canvas.drawText(
                reportData.subtitleLine,
                headerTextLeft,
                y + 42f,
                boldBodyPaint,
            )
            y += 54f
            canvas.drawText(
                reportData.preparedByLine,
                MARGIN,
                y,
                mutedPaint,
            )
            y += 10f
            canvas.drawLine(MARGIN, y, PAGE_WIDTH - MARGIN, y, dividerPaint)
            y += 16f

            // Collection Summary Box
            ensureSpace(108f)
            canvas.drawRect(MARGIN, y, PAGE_WIDTH - MARGIN, y + 92f, headerFillPaint)
            canvas.drawText("Collection Summary (Verified Payments Only)", MARGIN + 10f, y + 16f, headingPaint)
            canvas.drawText(
                reportData.netCollectedLine,
                MARGIN + 10f,
                y + 34f,
                boldBodyPaint,
            )
            canvas.drawText(
                reportData.verifiedModesLine,
                MARGIN + 10f,
                y + 50f,
                bodyPaint,
            )
            canvas.drawText(
                reportData.pendingLine,
                MARGIN + 10f,
                y + 66f,
                bodyPaint,
            )
            canvas.drawText(
                reportData.refundAndVisitsLine,
                MARGIN + 10f,
                y + 82f,
                bodyPaint,
            )
            y += 108f

            // Doctor-wise breakdown table
            ensureSpace(50f)
            canvas.drawText("Doctor-wise Collection Breakdown", MARGIN, y, headingPaint)
            y += 8f
            canvas.drawRect(MARGIN, y, PAGE_WIDTH - MARGIN, y + 20f, headerFillPaint)
            canvas.drawText("Doctor", MARGIN + 6f, y + 13f, boldBodyPaint)
            canvas.drawText("Visits", MARGIN + 185f, y + 13f, boldBodyPaint)
            canvas.drawText("Cash", MARGIN + 245f, y + 13f, boldBodyPaint)
            canvas.drawText("UPI", MARGIN + 315f, y + 13f, boldBodyPaint)
            canvas.drawText("Refunded", MARGIN + 385f, y + 13f, boldBodyPaint)
            canvas.drawText("Net Verified", MARGIN + 455f, y + 13f, boldBodyPaint)
            y += 24f

            if (summary.doctorBreakdowns.isEmpty()) {
                ensureSpace(22f)
                canvas.drawText("No doctor records for this selection.", MARGIN + 6f, y + 10f, mutedPaint)
                y += 22f
            } else {
                summary.doctorBreakdowns.forEach { row ->
                    ensureSpace(20f)
                    canvas.drawText(ellipsize(row.doctorName, 30), MARGIN + 6f, y + 11f, bodyPaint)
                    canvas.drawText("${row.totalAppointments} (${row.completedCount} done)", MARGIN + 185f, y + 11f, bodyPaint)
                    canvas.drawText("₹${row.verifiedCashInr}", MARGIN + 245f, y + 11f, bodyPaint)
                    canvas.drawText("₹${row.verifiedUpiInr}", MARGIN + 315f, y + 11f, bodyPaint)
                    canvas.drawText("₹${row.refundedInr}", MARGIN + 385f, y + 11f, bodyPaint)
                    canvas.drawText("₹${row.netCollectedInr}", MARGIN + 455f, y + 11f, boldBodyPaint)
                    y += 17f
                    canvas.drawLine(MARGIN, y, PAGE_WIDTH - MARGIN, y, dividerPaint)
                    y += 4f
                }
            }

            y += 12f
            ensureSpace(50f)
            canvas.drawText("Itemized Patient & Payment Ledger", MARGIN, y, headingPaint)
            y += 8f
            canvas.drawRect(MARGIN, y, PAGE_WIDTH - MARGIN, y + 20f, headerFillPaint)
            canvas.drawText("Token", MARGIN + 4f, y + 13f, boldBodyPaint)
            canvas.drawText("Patient", MARGIN + 48f, y + 13f, boldBodyPaint)
            canvas.drawText("Doctor", MARGIN + 175f, y + 13f, boldBodyPaint)
            canvas.drawText("Source", MARGIN + 295f, y + 13f, boldBodyPaint)
            canvas.drawText("Pay Status", MARGIN + 360f, y + 13f, boldBodyPaint)
            canvas.drawText("Mode / Amt", MARGIN + 445f, y + 13f, boldBodyPaint)
            y += 24f

            if (summary.itemizedRecords.isEmpty()) {
                ensureSpace(22f)
                canvas.drawText("No appointments recorded for $operatingDate.", MARGIN + 6f, y + 10f, mutedPaint)
                y += 22f
            } else {
                summary.itemizedRecords.forEach { appt ->
                    ensureSpace(22f)
                    val pStatus = appt.paymentStatusEnum()
                    val amountLabel = when {
                        pStatus == PaymentStatus.VERIFIED -> "${appt.paymentMethodEnum().name} ₹${appt.paidAmountInr}"
                        pStatus.isRefundedOrReversed() -> {
                            val rAmt = if (appt.refundedAmountInr > 0L) appt.refundedAmountInr else appt.paidAmountInr
                            "-₹$rAmt"
                        }
                        else -> "Exp ₹${appt.advanceAmountInr}"
                    }
                    canvas.drawText(appt.queueLabel(), MARGIN + 4f, y + 11f, boldBodyPaint)
                    canvas.drawText(ellipsize(appt.patientName, 20), MARGIN + 48f, y + 11f, bodyPaint)
                    canvas.drawText(ellipsize(appt.doctorName.ifBlank { "Unassigned" }, 19), MARGIN + 175f, y + 11f, bodyPaint)
                    canvas.drawText(appt.sourceEnum().name, MARGIN + 295f, y + 11f, bodyPaint)
                    canvas.drawText(pStatus.name.take(12), MARGIN + 360f, y + 11f, bodyPaint)
                    canvas.drawText(ellipsize(amountLabel, 14), MARGIN + 445f, y + 11f, boldBodyPaint)
                    y += 17f
                    canvas.drawLine(MARGIN, y, PAGE_WIDTH - MARGIN, y, dividerPaint)
                    y += 4f
                }
            }

            drawFooter(canvas, pageNumber)
            doc.finishPage(page)

            val output = ByteArrayOutputStream()
            doc.writeTo(output)
            return output.toByteArray()
        } finally {
            doc.close()
        }
    }

    suspend fun saveLocalPdf(
        context: Context,
        clinic: Clinic,
        operatingDate: String,
        doctorFilterLabel: String,
        summary: DailyCollectionSummary,
        generatedByLabel: String,
    ): Result<PdfExportResult> = withContext(Dispatchers.IO) {
        runCatching {
            val pdfBytes = buildPdfBytes(
                clinic = clinic,
                operatingDate = operatingDate,
                doctorFilterLabel = doctorFilterLabel,
                summary = summary,
                generatedByLabel = generatedByLabel,
            )
            val fileName = buildFileName(clinic = clinic, operatingDate = operatingDate)

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                    put(MediaStore.Downloads.MIME_TYPE, "application/pdf")
                    put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/ClinicQueue")
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val resolver = context.contentResolver
                val insertedUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                if (insertedUri != null) {
                    try {
                        resolver.openOutputStream(insertedUri)?.use { out ->
                            out.write(pdfBytes)
                            out.flush()
                        } ?: throw IllegalStateException("Unable to open PDF output stream.")
                        values.clear()
                        values.put(MediaStore.Downloads.IS_PENDING, 0)
                        resolver.update(insertedUri, values, null, null)
                        return@runCatching PdfExportResult(
                            uri = insertedUri,
                            fileName = fileName,
                            savedLocationLabel = "Saved to Downloads/ClinicQueue/$fileName",
                        )
                    } catch (e: Exception) {
                        runCatching { resolver.delete(insertedUri, null, null) }
                        // Fall through to FileProvider cache export below if MediaStore rejects (e.g. test shadow)
                    }
                }
            }

            val exportsDir = File(context.cacheDir, "exports").apply { mkdirs() }
            val outFile = File(exportsDir, fileName)
            outFile.outputStream().use { out ->
                out.write(pdfBytes)
                out.flush()
            }
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", outFile)
            PdfExportResult(
                uri = uri,
                fileName = fileName,
                savedLocationLabel = "Saved locally ($fileName)",
            )
        }
    }

    fun sharePdf(context: Context, exportResult: PdfExportResult) {
        val shareIntent = Intent(Intent.ACTION_SEND).apply {
            type = exportResult.mimeType
            putExtra(Intent.EXTRA_STREAM, exportResult.uri)
            putExtra(Intent.EXTRA_SUBJECT, exportResult.fileName)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(Intent.createChooser(shareIntent, "Share Daily Collection PDF"))
    }

    private fun ellipsize(raw: String, maxChars: Int): String {
        val clean = raw.trim()
        return if (clean.length <= maxChars) clean else clean.take((maxChars - 1).coerceAtLeast(1)) + "…"
    }
}
