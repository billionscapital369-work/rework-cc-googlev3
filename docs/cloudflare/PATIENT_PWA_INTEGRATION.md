# Patient PWA Integration & Cloudflare Pages Hosting

## 1. Overview
The ClinicQueue Patient Progressive Web App (`patient-pwa/`) allows patients to discover active clinics, book online appointments, and monitor their real-time queue position on any smartphone browser.

The PWA integrates directly with the Cloudflare backend via `patient-pwa/src/services/cloudflareApi.ts` and is hosted globally on Cloudflare Pages.

---

## 2. PWA Features & Capabilities

```
+-------------------------------------------------------------+
|                     Patient PWA Client                      |
+-------------------------------------------------------------+
| 1. Cloudflare Pages Hosting (Fast Global Edge Distribution) |
| 2. PII-Scrubbed Live Queue Streaming over WebSockets        |
| 3. Online Appointment Booking with Automatic Idempotency   |
| 4. Service Worker Offline Shell Caching                     |
+-------------------------------------------------------------+
                              │
                              ▼
        HTTPS / WSS to Cloudflare Worker & Durable Objects
```

---

## 3. Privacy & PII-Minimization
In compliance with strict healthcare data privacy requirements:
- The Patient PWA connects to the WebSocket endpoint `/v1/queue/ws` without administrative credentials.
- The Durable Object (`ClinicQueueRoom`) tags the connection as role `PATIENT`.
- Broadcasted payloads are strictly PII-scrubbed:
  - **Included**: `currentQueueNumber`, `currentQueueLabel`, `waitingCount`, `operatingDate`, `doctorId`.
  - **Excluded**: Patient names, mobile numbers, village/town names, advance payment details.
- Patients observe live queue movement without exposing any patient identifiable information.

---

## 4. Cloudflare Pages Deployment
- **Build Output Directory**: `patient-pwa/dist`
- **Build Command**: `npm run build`
- **Edge Routing**: All static assets are distributed across Cloudflare's global anycast network with zero hosting fees.
- **Environment Variables**:
  - `VITE_CLOUDFLARE_API_URL`: The HTTPS URL of the Cloudflare Worker API.
  - `VITE_CLOUDFLARE_WS_URL`: The WSS URL for real-time WebSocket updates.
