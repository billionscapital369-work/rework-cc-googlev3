package com.example.data

enum class BackendMode {
    FIREBASE,
    CLOUDFLARE
}

/**
 * Controls active backend selection for the Android application.
 *
 * Production safety rule:
 *   Firebase remains the active production backend by default.
 *   Cloudflare mode is disabled by default and requires explicit opt-in
 *   together with a valid HTTPS worker URL.
 */
object BackendModeConfig {
    const val CLOUDFLARE_ENABLED_DEFAULT: Boolean = false

    fun activeMode(enableCloudflare: Boolean = CLOUDFLARE_ENABLED_DEFAULT): BackendMode {
        return if (enableCloudflare) BackendMode.CLOUDFLARE else BackendMode.FIREBASE
    }
}
