package com.example.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

data class ClinicThemeOption(
    val id: String,
    val name: String,
    val description: String,
    val primary: Color,
    val secondary: Color,
    val tertiary: Color,
    val accent: Color,
    val supporting: Color,
    val surface: Color,
)

val ClinicThemeOptions = listOf(
    ClinicThemeOption("teal", "Healthcare Teal", "Existing teal, deep-blue and white clinic theme.", Color(0xFF087F8C), Color(0xFF173B57), Color(0xFF2A9D98), Color(0xFF62C5C2), Color(0xFF173B57), Color.White),
    ClinicThemeOption("chocolate-citrus", "Chocolate & Citrus", "Warm chocolate brown with orange, cream and soft yellow accents.", Color(0xFF653321), Color(0xFFE98220), Color(0xFFF2CF72), Color(0xFFD9B99B), Color(0xFF3A2118), Color(0xFFFFFCF6)),
    ClinicThemeOption("modern-vibrant", "Modern Vibrant", "Crimson, sunset orange, aqua, teal green and deep navy.", Color(0xFFA60E35), Color(0xFF051A2D), Color(0xFF10BBC3), Color(0xFFFEA24F), Color(0xFF068187), Color.White),
    ClinicThemeOption("gold-navy", "Gold & Navy", "Minimal white and grey surfaces with gold and navy accents.", Color(0xFF14213D), Color(0xFFFCA311), Color(0xFFE5E5E5), Color(0xFF000000), Color(0xFF000000), Color.White),
)

private val ClinicShapes = Shapes(
    extraSmall = RoundedCornerShape(10.dp),
    small = RoundedCornerShape(14.dp),
    medium = RoundedCornerShape(18.dp),
    large = RoundedCornerShape(22.dp),
    extraLarge = RoundedCornerShape(28.dp),
)

private fun clinicLightColorScheme(themeId: String) = when (themeId) {
    "chocolate-citrus" -> lightColorScheme(
        primary = Color(0xFF653321), onPrimary = Color.White,
        primaryContainer = Color(0xFFF2D9C8), onPrimaryContainer = Color(0xFF35180F),
        secondary = Color(0xFFE98220), onSecondary = Color(0xFF2C1608),
        secondaryContainer = Color(0xFFFFE5C7), onSecondaryContainer = Color(0xFF4C260B),
        tertiary = Color(0xFFF2CF72), onTertiary = Color(0xFF3B2A08),
        tertiaryContainer = Color(0xFFFFF0C8), onTertiaryContainer = Color(0xFF3B2A08),
        background = Color(0xFFFFF7EB), onBackground = Color(0xFF38271F),
        surface = Color(0xFFFFFCF6), onSurface = Color(0xFF38271F),
        surfaceVariant = Color(0xFFF3E6D6), onSurfaceVariant = Color(0xFF756052),
        outline = Color(0xFFD9C4AE), error = StatusUnavailableRed, errorContainer = StatusUnavailableContainer,
    )
    "modern-vibrant" -> lightColorScheme(
        primary = Color(0xFFA60E35), onPrimary = Color.White,
        primaryContainer = Color(0xFFF9DCE5), onPrimaryContainer = Color(0xFF4E061A),
        secondary = Color(0xFF051A2D), onSecondary = Color.White,
        secondaryContainer = Color(0xFFDCE8F2), onSecondaryContainer = Color(0xFF051A2D),
        tertiary = Color(0xFF10BBC3), onTertiary = Color(0xFF00383B),
        tertiaryContainer = Color(0xFFD2F5F5), onTertiaryContainer = Color(0xFF00383B),
        background = Color(0xFFFFF7F8), onBackground = Color(0xFF20232D),
        surface = Color.White, onSurface = Color(0xFF20232D),
        surfaceVariant = Color(0xFFF5E7EB), onSurfaceVariant = Color(0xFF5D6672),
        outline = Color(0xFF068187), inversePrimary = Color(0xFFFEA24F), error = StatusUnavailableRed, errorContainer = StatusUnavailableContainer,
    )
    "gold-navy" -> lightColorScheme(
        primary = Color(0xFF14213D), onPrimary = Color.White,
        primaryContainer = Color(0xFFDCE3EF), onPrimaryContainer = Color(0xFF14213D),
        secondary = Color(0xFFFCA311), onSecondary = Color(0xFF251700),
        secondaryContainer = Color(0xFFFFE8BD), onSecondaryContainer = Color(0xFF3A2600),
        tertiary = Color(0xFF667085), onTertiary = Color.White,
        tertiaryContainer = Color(0xFFE5E5E5), onTertiaryContainer = Color(0xFF242B36),
        background = Color(0xFFF5F6F8), onBackground = Color.Black,
        surface = Color.White, onSurface = Color.Black,
        surfaceVariant = Color(0xFFE5E5E5), onSurfaceVariant = Color(0xFF596273),
        outline = Color(0xFFC7CCD4), error = StatusUnavailableRed, errorContainer = StatusUnavailableContainer,
    )
    else -> lightColorScheme(
        primary = ClinicBluePrimary, onPrimary = ClinicBlueOnPrimary,
        primaryContainer = ClinicBlueContainer, onPrimaryContainer = ClinicBlueOnContainer,
        secondary = ClinicRoyalSecondary, onSecondary = ClinicRoyalOnSecondary,
        secondaryContainer = ClinicRoyalContainer, onSecondaryContainer = ClinicRoyalOnContainer,
        tertiary = ClinicCyanTertiary, onTertiary = ClinicCyanOnTertiary,
        tertiaryContainer = ClinicCyanContainer, onTertiaryContainer = ClinicCyanOnContainer,
        background = ClinicBackgroundLight, onBackground = ClinicOnSurfaceLight,
        surface = ClinicSurfaceLight, onSurface = ClinicOnSurfaceLight,
        surfaceVariant = ClinicSurfaceVariantLight, onSurfaceVariant = ClinicOnSurfaceVariantLight,
        outline = ClinicOutlineLight, error = StatusUnavailableRed, errorContainer = StatusUnavailableContainer,
    )
}

private fun clinicDarkColorScheme(themeId: String) = when (themeId) {
    "chocolate-citrus" -> darkColorScheme(
        primary = Color(0xFFE9A16E), onPrimary = Color(0xFF3A1C11),
        primaryContainer = Color(0xFF563021), onPrimaryContainer = Color(0xFFFFE2D1),
        secondary = Color(0xFFFFB45E), onSecondary = Color(0xFF3A1D00),
        tertiary = Color(0xFFF2CF72), background = Color(0xFF1D1713),
        surface = Color(0xFF2A211B), surfaceVariant = Color(0xFF3A2D24),
        onSurface = Color(0xFFFFF5EA), onSurfaceVariant = Color(0xFFD8C4B2),
        outline = Color(0xFF806653), error = StatusUnavailableRed,
    )
    "modern-vibrant" -> darkColorScheme(
        primary = Color(0xFFFF8EAA), onPrimary = Color(0xFF4E061A),
        primaryContainer = Color(0xFF74102D), onPrimaryContainer = Color(0xFFFFD9E3),
        secondary = Color(0xFF9DB7D1), onSecondary = Color(0xFF051A2D),
        tertiary = Color(0xFF63DDE1), background = Color(0xFF111923),
        surface = Color(0xFF1A2531), surfaceVariant = Color(0xFF293744),
        onSurface = Color(0xFFF6F3F5), onSurfaceVariant = Color(0xFFC6BFC5),
        outline = Color(0xFF4CBFC3), inversePrimary = Color(0xFFFEA24F), error = StatusUnavailableRed,
    )
    "gold-navy" -> darkColorScheme(
        primary = Color(0xFFFCA311), onPrimary = Color(0xFF251700),
        primaryContainer = Color(0xFF62430C), onPrimaryContainer = Color(0xFFFFE8BD),
        secondary = Color(0xFFB6C5E0), onSecondary = Color(0xFF14213D),
        tertiary = Color(0xFFBFC4CE), background = Color(0xFF0D1422),
        surface = Color(0xFF172238), surfaceVariant = Color(0xFF26334A),
        onSurface = Color(0xFFF4F5F7), onSurfaceVariant = Color(0xFFC2C9D4),
        outline = Color(0xFF647086), error = StatusUnavailableRed,
    )
    else -> darkColorScheme(
        primary = ClinicBluePrimaryDark, onPrimary = ClinicBlueOnPrimaryDark,
        primaryContainer = ClinicBlueContainerDark, onPrimaryContainer = ClinicBlueOnContainerDark,
        secondary = ClinicRoyalSecondary, onSecondary = ClinicRoyalOnSecondary,
        secondaryContainer = ClinicSurfaceVariantDark, onSecondaryContainer = ClinicOnSurfaceDark,
        tertiary = ClinicCyanTertiary, onTertiary = ClinicCyanOnTertiary,
        tertiaryContainer = ClinicCyanContainer, onTertiaryContainer = ClinicCyanOnContainer,
        background = ClinicBackgroundDark, onBackground = ClinicOnSurfaceDark,
        surface = ClinicSurfaceDark, onSurface = ClinicOnSurfaceDark,
        surfaceVariant = ClinicSurfaceVariantDark, onSurfaceVariant = ClinicOnSurfaceVariantDark,
        outline = ClinicOutlineDark, error = StatusUnavailableRed, errorContainer = StatusUnavailableContainer,
    )
}

@Composable
fun ClinicQueueTheme(
    themeId: String = "teal",
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    val normalizedThemeId = ClinicThemeOptions.firstOrNull { it.id == themeId }?.id ?: "teal"
    val colorScheme = if (darkTheme) clinicDarkColorScheme(normalizedThemeId) else clinicLightColorScheme(normalizedThemeId)
    MaterialTheme(colorScheme = colorScheme, typography = ClinicTypography, shapes = ClinicShapes, content = content)
}
