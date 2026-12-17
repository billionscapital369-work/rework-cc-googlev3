# Android Native Application Integration Guide

## 1. Overview
The ClinicQueue native Android application (`app/`) integrates with the Cloudflare backend through `com.example.data.CloudflareRepository.kt`.

By moving away from Firebase Authentication, Firestore listeners, and Firebase Cloud Messaging (FCM), the Android application achieves complete independence from Google Play Services, allowing it to run smoothly on any Android device, custom AOSP ROMs, and low-cost tablets.

---

## 2. Architecture & Responsibilities

```
+--------------------------------------------------------------------+
|                         Android Application                        |
+---------------------------------+----------------------------------+
|          UI / Compose           |    ViewModels (StateFlow)        |
+---------------------------------+----------------------------------+
                                  │
                                  ▼
+--------------------------------------------------------------------+
|                  CloudflareRepository.kt                           |
+---------------------------------+----------------------------------+
|  1. Encrypted Token Storage     |  4. Online / Walk-in Booking     |
|  2. First-Party Auth (REST)     |  5. Queue Status Transitions     |
|  3. Public Directory Queries    |  6. Live WebSocket Queue Flow    |
+---------------------------------+----------------------------------+
                                  │
                                  ▼
                 HTTPS / WSS to Cloudflare Worker
```

---

## 3. Key Components

### 3.1 First-Party Authentication
- Handled via `CloudflareRepository.login(email, password)` and `register()`.
- Access and Refresh tokens are persisted in private SharedPreferences (`clinicqueue_cf_auth`).
- Transparent token refresh: When an API request encounters HTTP 401, the repository intercepts the failure, exchanges the refresh token via `/v1/auth/refresh`, and transparently replays the original request.

### 3.2 Real-time Queue Alerts (WebSocket Foreground Service)
- Replaces Firebase Cloud Messaging (FCM) with a low-overhead, persistent WebSocket connection to `/v1/queue/ws`.
- Connects using standard OkHttp WebSocket client.
- When the doctor calls the next patient (`PATIENT_CALLED`), the WebSocket delivers the event instantly to the Android app.
- Triggers native text-to-speech (TTS) voice announcements and notification chimes without external push notification services.

### 3.3 Zero-Mock Fail-Closed Guarantee
`CloudflareRepository.kt` does not contain fallback sample data or demo bypasses. If the network or backend is unreachable, it propagates explicit `IllegalStateException` or `IOException` to the ViewModel, allowing the UI to present accurate connectivity notices to clinic staff.
