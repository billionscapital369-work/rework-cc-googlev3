package com.example.data

import com.example.BuildConfig

enum class BackendMode {
    FIREBASE,
    CLOUDFLARE
}

/**
 * Controls active backend selection for the Android application.
 *
 * Production safety rule:
 *   Firebase remains the active production backend by default.
 *   Cloudflare mode is disabled by default and requires BOTH explicit opt-in
 *   AND a valid HTTPS worker URL.
 */
object BackendModeConfig {
    const val CLOUDFLARE_ENABLED_DEFAULT: Boolean = false

    fun activeMode(enableCloudflare: Boolean = CLOUDFLARE_ENABLED_DEFAULT): BackendMode {
        return if (enableCloudflare) BackendMode.CLOUDFLARE else BackendMode.FIREBASE
    }

    fun resolveRuntimeMode(
        enableCloudflare: Boolean = BuildConfig.CLOUDFLARE_ENABLED,
        apiBaseUrl: String = BuildConfig.CLOUDFLARE_API_BASE_URL,
    ): BackendMode {
        return if (enableCloudflare && apiBaseUrl.trim().startsWith("https://")) {
            BackendMode.CLOUDFLARE
        } else {
            BackendMode.FIREBASE
        }
    }
}
