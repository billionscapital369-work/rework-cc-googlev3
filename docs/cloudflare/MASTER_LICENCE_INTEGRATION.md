# Master Licence Integration & Verification Architecture

## 1. System Separation & Authority Boundaries

The ClinicQueue Master Licence Control system:
- Runs as an independent, sovereign Cloudflare Worker: `https://clinicqueue-license-api.billionscapital369.workers.dev`.
- Is managed via `master-dashboard/` and the `svanam-clinicqueue-control` repository.
- Is **authoritative, external, and strictly immutable** from the clinic application codebase.
- No licence records or bypass logic are copied or emulated in the clinic application.

---

## 2. Verification Protocol

Every operational and tenant-protected route processed by the ClinicQueue Cloudflare Worker API verifies that the configured clinic project (`env.CLINIC_PROJECT_ID`) holds an active licence matching `clinic-api/src/license-core.js`.

```
Incoming Request
      │
      ▼
Resolve env.CLINIC_PROJECT_ID (fail closed if missing -> CLINIC_PROJECT_ID_MISSING)
      │
      ▼
Check Keyed In-Memory Cache (TTL: 5s, scoped by endpoint + projectId)
      │
      ├─── Valid & Cached ──► Proceed to Route
      │
      └─── Expired or Empty
                 │
                 ▼
          POST to Master Licence API:
          `https://clinicqueue-license-api.billionscapital369.workers.dev`
          Headers: `Content-Type: application/json`
          Body:
          {
            "projectId": "<CLINIC_PROJECT_ID>"
          }
                 │
                 ├─── Network/5xx Error ──► Clear cache, return HTTP 503 (LICENSE_SERVICE_UNAVAILABLE)
                 ├─── Mismatched payload.projectId ──► HTTP 403 (WRONG_PROJECT)
                 ├─── Expired TRIAL or expired/paused/not-found ──► HTTP 403 (EXPIRED / PAUSED / NOT_FOUND)
                 └─── Active (TRIAL with future expiry or LIFETIME) ──► Update Cache (TTL: 5s) & Proceed
```

---

## 3. Strict Fail-Closed Design

1. **Missing Project ID**: If `CLINIC_PROJECT_ID` is empty, unset, or a placeholder value, requests fail immediately (`CLINIC_PROJECT_ID_MISSING`).
2. **Project Mismatch Protection**: Both client-supplied `:clinicId`/context project hints and the Master Worker response `payload.projectId` must match `env.CLINIC_PROJECT_ID`; mismatches fail with HTTP `403` (`WRONG_PROJECT`).
3. **Trial Expiry Enforcement**: Even if stale status text says `ACTIVE`, `licenseType === "TRIAL"` with `expiresAt <= now` is rejected as `EXPIRED`.
4. **Network Outage**: Any network failure or non-OK HTTP status from the Master Worker invalidates cached status and fails closed (`LICENSE_SERVICE_UNAVAILABLE`).
5. **No Local Bypass**: The Worker contains no `ALLOW_DEV_FALLBACK` or prototype licence bypass switches.
