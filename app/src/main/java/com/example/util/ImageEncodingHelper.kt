package com.example.util

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.roundToInt

object ImageEncodingHelper {

    suspend fun encodeImageUriToDataUrl(
        context: Context,
        uri: Uri,
        maxDimensionPx: Int = 512,
        maxDataUrlChars: Int = 350_000,
        cropToSquare: Boolean = false,
    ): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            val resolver = context.contentResolver
            // Read the provider stream once. Some photo-picker/cloud providers do not
            // reliably reopen the same URI for a second decode pass.
            val imageBytes = resolver.openInputStream(uri)?.use { it.readBytes() }
                ?: resolver.openAssetFileDescriptor(uri, "r")?.use { descriptor ->
                    descriptor.createInputStream().use { it.readBytes() }
                }
                ?: throw IllegalStateException("Unable to open the selected image. Please choose the photo again or select it from your device gallery.")

            require(imageBytes.isNotEmpty()) { "The selected image is empty. Please choose another image." }

            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(imageBytes, 0, imageBytes.size, bounds)
            require(bounds.outWidth > 0 && bounds.outHeight > 0) {
                "This file could not be decoded as an image. Please select a JPG or PNG photo."
            }

            var sampleSize = 1
            while (max(bounds.outWidth / sampleSize, bounds.outHeight / sampleSize) > maxDimensionPx * 2) {
                sampleSize *= 2
            }
            val options = BitmapFactory.Options().apply { inSampleSize = sampleSize }
            var bitmap = BitmapFactory.decodeByteArray(imageBytes, 0, imageBytes.size, options)
                ?: throw IllegalStateException("Unable to decode the selected image. Please try another JPG or PNG file.")

            try {
                if (cropToSquare) {
                    val side = minOf(bitmap.width, bitmap.height)
                    val left = (bitmap.width - side) / 2
                    val top = (bitmap.height - side) / 2
                    val square = Bitmap.createBitmap(bitmap, left, top, side, side)
                    if (square !== bitmap) {
                        bitmap.recycle()
                        bitmap = square
                    }
                }

                val maxSide = max(bitmap.width, bitmap.height)
                if (maxSide > maxDimensionPx) {
                    val scale = maxDimensionPx.toFloat() / maxSide.toFloat()
                    val scaled = Bitmap.createScaledBitmap(
                        bitmap,
                        (bitmap.width * scale).roundToInt().coerceAtLeast(1),
                        (bitmap.height * scale).roundToInt().coerceAtLeast(1),
                        true,
                    )
                    if (scaled !== bitmap) {
                        bitmap.recycle()
                        bitmap = scaled
                    }
                }

                val baos = ByteArrayOutputStream()
                var encoded = ""
                for (quality in listOf(84, 74, 64, 54, 44)) {
                    baos.reset()
                    bitmap.compress(Bitmap.CompressFormat.JPEG, quality, baos)
                    val candidate = "data:image/jpeg;base64," + Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
                    if (candidate.length <= maxDataUrlChars) {
                        encoded = candidate
                        break
                    }
                }
                require(encoded.isNotEmpty()) {
                    "The selected image is too large after compression. Please choose a smaller image."
                }
                encoded
            } finally {
                if (!bitmap.isRecycled) bitmap.recycle()
            }
        }
    }

    fun decodeBase64ImageBitmap(dataUrl: String): Bitmap? {
        if (dataUrl.isBlank()) return null
        val marker = ";base64,"
        val idx = dataUrl.indexOf(marker)
        if (!dataUrl.startsWith("data:image/") || idx <= 0) return null
        return runCatching {
            val base64Part = dataUrl.substring(idx + marker.length)
            val bytes = Base64.decode(base64Part, Base64.DEFAULT)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        }.getOrNull()
    }
}
