# Master Licence Integration & Verification Architecture

## 1. System Separation & Authority Boundaries

The ClinicQueue Master Licence Control system:
- Runs as an independent, sovereign Cloudflare Worker: `https://clinicqueue-license-api.billionscapital369.workers.dev`.
- Is managed via `master-dashboard/` and the `svanam-clinicqueue-control` repository.
- Is **authoritative, external, and strictly immutable** from the clinic application codebase.
- No licence data, rules, or state machines are copied, modified, or bypassed in the clinic application.

---

## 2. Verification Protocol

Every operational request processed by the ClinicQueue Cloudflare Worker API verifies that the clinic holds an active, valid licence.

```
Incoming Request
      │
      ▼
Check In-Memory Cache (TTL: 15s)
      │
      ├─── Valid & Cached ──► Proceed to Route
      │
      └─── Expired or Empty
                 │
                 ▼
          POST to Master Licence API:
          `https://clinicqueue-license-api.billionscapital369.workers.dev/v1/license/validate`
          Headers: `Content-Type: application/json`
          Body:
          {
            "licenseKey": "CLINIC_LICENCE_KEY_FROM_SECRETS",
            "now": 1797500000000
          }
                 │
                 ├─── Response: status !== "ACTIVE" ──► HTTP 403 (LICENSE_PAUSED / EXPIRED)
                 │
                 └─── Response: status === "ACTIVE" ──► Update Cache (TTL: 15s) & Proceed
```

---

## 3. Strict Fail-Closed Design

The integration adheres to strict fail-closed security:
1. **Missing Key**: If `CLINIC_LICENCE_KEY` is empty, unset, or contains placeholder strings, requests fail immediately with `LICENSE_KEY_MISSING`.
2. **Network Outage**: If the Master Licence API is unreachable or returns HTTP 5xx, the clinic backend rejects operational writes with `LICENSE_VERIFICATION_FAILED` to prevent unlicenced operation during connectivity disruptions.
3. **Instant Revocation**: Because cache TTL is capped at 15 seconds, administrative suspension or licence expiry from the Master Dashboard takes effect clinic-wide within 15 seconds.
4. **No Local Bypass**: The application contains no bypass flags or local licence emulation fallbacks in production.
