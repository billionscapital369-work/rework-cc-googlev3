package com.example.util

import android.util.Log
import com.example.domain.Appointment
import com.example.domain.Clinic
import com.example.domain.PatientProfileRecord
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit

data class GoogleDriveFolderHierarchy(
    val rootFolderId: String,
    val rootFolderName: String,
    val adminFolderId: String,
    val backupsFolderId: String,
    val appointmentReportsFolderId: String,
    val villageReportsFolderId: String,
    val healthCampsFolderId: String,
    val dataExportsFolderId: String,
)

data class DriveBackupFileItem(
    val id: String,
    val name: String,
    val mimeType: String,
    val createdTime: String,
    val sizeBytes: Long,
    val webViewLink: String,
)

data class DriveBackupResult(
    val fileId: String,
    val fileName: String,
    val timestamp: String,
    val viewLink: String,
    val patientCount: Int,
    val appointmentCount: Int,
)

data class DriveRestoreValidation(
    val isValid: Boolean,
    val clinicId: String,
    val backupTimestamp: String,
    val patientCount: Int,
    val appointmentCount: Int,
    val rawJson: String,
    val errorMessage: String? = null,
)

object GoogleDriveService {
    private const val TAG = "GoogleDriveService"
    private const val DRIVE_API_BASE = "https://www.googleapis.com/drive/v3"
    private const val DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart"

    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

    /**
     * Creates or locates the dedicated folder hierarchy for a clinic in Google Drive:
     * ClinicQueue – [Clinic Name]
     *  ├── 01 – Clinic Administration
     *  ├── 02 – Patient Directory Backups
     *  ├── 03 – Appointment Reports
     *  ├── 04 – Village-wise Reports
     *  ├── 05 – Health Camps & Events
     *  └── 06 – Data Exports & Backups
     */
    suspend fun setupClinicFolderHierarchy(
        accessToken: String,
        clinicName: String,
    ): Result<GoogleDriveFolderHierarchy> = withContext(Dispatchers.IO) {
        try {
            val rootName = "ClinicQueue – ${clinicName.trim().ifBlank { "Clinic" }}"
            val rootId = findOrCreateFolder(accessToken, rootName, parentId = null)

            val f01 = findOrCreateFolder(accessToken, "01 – Clinic Administration", parentId = rootId)
            val f02 = findOrCreateFolder(accessToken, "02 – Patient Directory Backups", parentId = rootId)
            val f03 = findOrCreateFolder(accessToken, "03 – Appointment Reports", parentId = rootId)
            val f04 = findOrCreateFolder(accessToken, "04 – Village-wise Reports", parentId = rootId)
            val f05 = findOrCreateFolder(accessToken, "05 – Health Camps & Events", parentId = rootId)
            val f06 = findOrCreateFolder(accessToken, "06 – Data Exports & Backups", parentId = rootId)

            Result.success(
                GoogleDriveFolderHierarchy(
                    rootFolderId = rootId,
                    rootFolderName = rootName,
                    adminFolderId = f01,
                    backupsFolderId = f02,
                    appointmentReportsFolderId = f03,
                    villageReportsFolderId = f04,
                    healthCampsFolderId = f05,
                    dataExportsFolderId = f06,
                )
            )
        } catch (e: Exception) {
            Log.e(TAG, "Error setting up Drive folders", e)
            Result.failure(e)
        }
    }

    private fun findOrCreateFolder(accessToken: String, folderName: String, parentId: String?): String {
        // Query if folder already exists in the parent
        val query = if (parentId != null) {
            "name = '${folderName.replace("'", "\\'")}' and mimeType = 'application/vnd.google-apps.folder' and '${parentId}' in parents and trashed = false"
        } else {
            "name = '${folderName.replace("'", "\\'")}' and mimeType = 'application/vnd.google-apps.folder' and 'root' in parents and trashed = false"
        }

        val url = "$DRIVE_API_BASE/files?q=${java.net.URLEncoder.encode(query, "UTF-8")}&fields=files(id,name)&spaces=drive"
        val searchReq = Request.Builder()
            .url(url)
            .addHeader("Authorization", "Bearer $accessToken")
            .get()
            .build()

        httpClient.newCall(searchReq).execute().use { response ->
            if (response.isSuccessful) {
                val body = response.body?.string().orEmpty()
                val json = JSONObject(body)
                val files = json.optJSONArray("files")
                if (files != null && files.length() > 0) {
                    return files.getJSONObject(0).getString("id")
                }
            }
        }

        // Folder not found; create it
        val meta = JSONObject().apply {
            put("name", folderName)
            put("mimeType", "application/vnd.google-apps.folder")
            if (parentId != null) {
                put("parents", JSONArray().put(parentId))
            }
        }

        val createReq = Request.Builder()
            .url("$DRIVE_API_BASE/files")
            .addHeader("Authorization", "Bearer $accessToken")
            .post(meta.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
            .build()

        httpClient.newCall(createReq).execute().use { response ->
            if (!response.isSuccessful) {
                val err = response.body?.string().orEmpty()
                throw IOException("Failed to create Drive folder '$folderName': HTTP ${response.code} $err")
            }
            val created = JSONObject(response.body?.string().orEmpty())
            return created.getString("id")
        }
    }

    /**
     * Uploads a file to a specific Drive folder using multipart upload.
     */
    suspend fun uploadFile(
        accessToken: String,
        folderId: String,
        fileName: String,
        mimeType: String,
        contentBytes: ByteArray,
    ): Result<DriveBackupFileItem> = withContext(Dispatchers.IO) {
        try {
            val metadata = JSONObject().apply {
                put("name", fileName)
                put("parents", JSONArray().put(folderId))
            }

            val requestBody = MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart(
                    "metadata",
                    null,
                    metadata.toString().toRequestBody("application/json; charset=UTF-8".toMediaType())
                )
                .addFormDataPart(
                    "file",
                    fileName,
                    contentBytes.toRequestBody(mimeType.toMediaType())
                )
                .build()

            val request = Request.Builder()
                .url(DRIVE_UPLOAD_BASE)
                .addHeader("Authorization", "Bearer $accessToken")
                .post(requestBody)
                .build()

            httpClient.newCall(request).execute().use { response ->
                if (!response.isSuccessful) {
                    val err = response.body?.string().orEmpty()
                    return@withContext Result.failure(IOException("Upload failed: HTTP ${response.code} $err"))
                }
                val respJson = JSONObject(response.body?.string().orEmpty())
                val fileId = respJson.getString("id")
                val name = respJson.optString("name", fileName)
                val viewLink = "https://drive.google.com/file/d/$fileId/view"

                Result.success(
                    DriveBackupFileItem(
                        id = fileId,
                        name = name,
                        mimeType = mimeType,
                        createdTime = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply {
                            timeZone = TimeZone.getTimeZone("UTC")
                        }.format(Date()),
                        sizeBytes = contentBytes.size.toLong(),
                        webViewLink = viewLink,
                    )
                )
            }
        } catch (e: Exception) {
            Log.e(TAG, "Error uploading file to Drive", e)
            Result.failure(e)
        }
    }

    /**
     * Lists backup files in a Drive folder.
     */
    suspend fun listFolderFiles(
        accessToken: String,
        folderId: String,
    ): Result<List<DriveBackupFileItem>> = withContext(Dispatchers.IO) {
        try {
            val query = "'${folderId}' in parents and trashed = false"
            val url = "$DRIVE_API_BASE/files?q=${java.net.URLEncoder.encode(query, "UTF-8")}&fields=files(id,name,mimeType,createdTime,size,webViewLink)&orderBy=createdTime desc&pageSize=50"

            val req = Request.Builder()
                .url(url)
                .addHeader("Authorization", "Bearer $accessToken")
                .get()
                .build()

            httpClient.newCall(req).execute().use { response ->
                if (!response.isSuccessful) {
                    val err = response.body?.string().orEmpty()
                    return@withContext Result.failure(IOException("Failed to list files: HTTP ${response.code} $err"))
                }
                val json = JSONObject(response.body?.string().orEmpty())
                val filesArr = json.optJSONArray("files") ?: JSONArray()
                val list = mutableListOf<DriveBackupFileItem>()
                for (i in 0 until filesArr.length()) {
                    val item = filesArr.getJSONObject(i)
                    val id = item.getString("id")
                    list.add(
                        DriveBackupFileItem(
                            id = id,
                            name = item.optString("name", "Untitled"),
                            mimeType = item.optString("mimeType", "application/octet-stream"),
                            createdTime = item.optString("createdTime", ""),
                            sizeBytes = item.optLong("size", 0L),
                            webViewLink = item.optString("webViewLink", "https://drive.google.com/file/d/$id/view"),
                        )
                    )
                }
                Result.success(list)
            }
        } catch (e: Exception) {
            Log.e(TAG, "Error listing Drive files", e)
            Result.failure(e)
        }
    }

    /**
     * Downloads file content as text from Google Drive.
     */
    suspend fun downloadFileText(accessToken: String, fileId: String): Result<String> = withContext(Dispatchers.IO) {
        try {
            val url = "$DRIVE_API_BASE/files/$fileId?alt=media"
            val req = Request.Builder()
                .url(url)
                .addHeader("Authorization", "Bearer $accessToken")
                .get()
                .build()

            httpClient.newCall(req).execute().use { response ->
                if (!response.isSuccessful) {
                    val err = response.body?.string().orEmpty()
                    return@withContext Result.failure(IOException("Download failed: HTTP ${response.code} $err"))
                }
                val text = response.body?.string().orEmpty()
                Result.success(text)
            }
        } catch (e: Exception) {
            Log.e(TAG, "Error downloading file from Drive", e)
            Result.failure(e)
        }
    }

    /**
     * Generates standard Patient Directory Backup JSON.
     */
    fun generatePatientDirectoryBackupJson(
        clinic: Clinic,
        patients: List<PatientProfileRecord>,
        appointments: List<Appointment>,
    ): String {
        val root = JSONObject()
        root.put("schemaVersion", "1.0")
        root.put("backupType", "CLINICQUEUE_PATIENT_DIRECTORY")
        root.put("clinicId", clinic.id)
        root.put("clinicName", clinic.clinicName)
        root.put("timestamp", SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date()))

        val patientsArr = JSONArray()
        patients.forEach { p ->
            patientsArr.put(
                JSONObject().apply {
                    put("patientId", p.patientId)
                    put("name", p.name)
                    put("mobileNumber", p.mobileNumber)
                    put("village", p.village)
                    put("registrationDate", p.registrationDate)
                    put("lastVisitDate", p.lastVisitDate)
                    put("whatsappConsent", p.whatsappConsent)
                    put("whatsappConsentDate", p.whatsappConsentDate)
                }
            )
        }
        root.put("patients", patientsArr)

        val apptsArr = JSONArray()
        appointments.forEach { a ->
            apptsArr.put(
                JSONObject().apply {
                    put("appointmentId", a.id)
                    put("operatingDate", a.operatingDate)
                    put("queueNumber", a.queueNumber)
                    put("queueLabel", a.queueLabel())
                    put("patientName", a.patientName)
                    put("mobileNumber", a.mobileNumber)
                    put("villageOrTown", a.villageOrTown)
                    put("doctorId", a.doctorId)
                    put("doctorName", a.doctorName)
                    put("queueStatus", a.queueStatus)
                    put("paymentStatus", a.paymentStatus)
                    put("paidAmountInr", a.paidAmountInr)
                }
            )
        }
        root.put("appointments", apptsArr)
        return root.toString(2)
    }

    /**
     * Generates CSV format for Patient Directory.
     */
    fun generatePatientDirectoryCsv(patients: List<PatientProfileRecord>): String {
        val sb = StringBuilder()
        sb.append("Patient ID,Full Name,Mobile Number,Village/Town,Registration Date,Last Visit,WhatsApp Consent\n")
        patients.forEach { p ->
            sb.append("\"${escapeCsv(p.patientId)}\",")
            sb.append("\"${escapeCsv(p.name)}\",")
            sb.append("\"${escapeCsv(p.mobileNumber)}\",")
            sb.append("\"${escapeCsv(p.village)}\",")
            sb.append("\"${escapeCsv(p.registrationDate)}\",")
            sb.append("\"${escapeCsv(p.lastVisitDate)}\",")
            sb.append("${if (p.whatsappConsent) "YES" else "NO"}\n")
        }
        return sb.toString()
    }

    /**
     * Generates CSV format for Daily Appointment Register.
     */
    fun generateAppointmentsSummaryCsv(clinic: Clinic, appointments: List<Appointment>): String {
        val sb = StringBuilder()
        sb.append("Clinic: ${clinic.clinicName} (ID: ${clinic.id})\n")
        sb.append("Export Date: ${SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())}\n\n")
        sb.append("Queue Number,Booking Ref,Operating Date,Patient Name,Mobile,Village/Town,Doctor,Source,Queue Status,Payment Status,Paid Amount (INR)\n")
        appointments.sortedBy { it.operatingDate + "_" + it.queueNumber }.forEach { a ->
            sb.append("${a.queueNumber},")
            sb.append("\"${escapeCsv(a.bookingRef)}\",")
            sb.append("\"${escapeCsv(a.operatingDate)}\",")
            sb.append("\"${escapeCsv(a.patientName)}\",")
            sb.append("\"${escapeCsv(a.mobileNumber)}\",")
            sb.append("\"${escapeCsv(a.villageOrTown)}\",")
            sb.append("\"${escapeCsv(a.doctorName.ifBlank { a.doctorId })}\",")
            sb.append("\"${escapeCsv(a.bookingSource)}\",")
            sb.append("\"${escapeCsv(a.queueStatus)}\",")
            sb.append("\"${escapeCsv(a.paymentStatus)}\",")
            sb.append("${a.paidAmountInr}\n")
        }
        return sb.toString()
    }

    /**
     * Generates Village-wise Patient Distribution Report CSV.
     */
    fun generateVillageWiseReportCsv(patients: List<PatientProfileRecord>): String {
        val sb = StringBuilder()
        sb.append("Village/Town,Patient Count,Percentage\n")
        val total = patients.size.coerceAtLeast(1)
        val grouped = patients.groupBy { it.village.ifBlank { "Unspecified" } }
            .mapValues { it.value.size }
            .toList()
            .sortedByDescending { it.second }

        grouped.forEach { (village, count) ->
            val pct = "%.1f".format(Locale.US, (count.toDouble() / total.toDouble()) * 100.0)
            sb.append("\"${escapeCsv(village)}\",$count,$pct%\n")
        }
        return sb.toString()
    }

    /**
     * Validates a backup JSON string before restore.
     */
    fun validateBackupJson(rawJson: String): DriveRestoreValidation {
        return try {
            val json = JSONObject(rawJson)
            val clinicId = json.optString("clinicId", "")
            val timestamp = json.optString("timestamp", "Unknown")
            val patientsArr = json.optJSONArray("patients") ?: JSONArray()
            val apptsArr = json.optJSONArray("appointments") ?: JSONArray()

            if (patientsArr.length() == 0 && apptsArr.length() == 0) {
                DriveRestoreValidation(
                    isValid = false,
                    clinicId = clinicId,
                    backupTimestamp = timestamp,
                    patientCount = 0,
                    appointmentCount = 0,
                    rawJson = rawJson,
                    errorMessage = "Backup file is empty (contains no patient or appointment records)."
                )
            } else {
                DriveRestoreValidation(
                    isValid = true,
                    clinicId = clinicId,
                    backupTimestamp = timestamp,
                    patientCount = patientsArr.length(),
                    appointmentCount = apptsArr.length(),
                    rawJson = rawJson,
                    errorMessage = null
                )
            }
        } catch (e: Exception) {
            DriveRestoreValidation(
                isValid = false,
                clinicId = "",
                backupTimestamp = "",
                patientCount = 0,
                appointmentCount = 0,
                rawJson = rawJson,
                errorMessage = "Invalid JSON format: ${e.message}"
            )
        }
    }

    private fun escapeCsv(value: String): String = value.replace("\"", "\"\"")
}
