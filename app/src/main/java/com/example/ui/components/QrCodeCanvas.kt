package com.example.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.example.util.QrCodeGenerator

@Composable
fun ScannableQrCode(
    payload: String,
    contentDesc: String,
    modifier: Modifier = Modifier,
    size: Dp = 188.dp,
    onClick: (() -> Unit)? = null,
) {
    val matrix = remember(payload) { QrCodeGenerator.encode(payload) }
    val shape = RoundedCornerShape(16.dp)
    val baseModifier = modifier
        .size(size)
        .clip(shape)
        .background(Color.White)
        .border(1.5.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.6f), shape)
        .let { m -> if (onClick != null) m.clickable(onClick = onClick) else m }
        .padding(12.dp)
        .semantics { contentDescription = contentDesc }

    Box(modifier = baseModifier, contentAlignment = Alignment.Center) {
        Canvas(modifier = Modifier.size(size - 24.dp)) {
            val quietZone = 2
            val totalModules = matrix.size + quietZone * 2
            val moduleSize = minOf(this.size.width, this.size.height) / totalModules.toFloat()
            val offsetX = (this.size.width - moduleSize * totalModules) / 2f
            val offsetY = (this.size.height - moduleSize * totalModules) / 2f

            drawRect(color = Color.White, size = this.size)
            for (y in 0 until matrix.size) {
                for (x in 0 until matrix.size) {
                    if (matrix.isDark(x, y)) {
                        drawRect(
                            color = Color.Black,
                            topLeft = Offset(
                                x = offsetX + (x + quietZone) * moduleSize,
                                y = offsetY + (y + quietZone) * moduleSize,
                            ),
                            size = Size(moduleSize + 0.5f, moduleSize + 0.5f),
                        )
                    }
                }
            }
        }
    }
}
