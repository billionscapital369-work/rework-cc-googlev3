# ClinicQueue — Final Phase 1 Audit Corrections, Source Synchronisation & Cloudflare Architecture

**Status:** Phase 1 Complete — Audit Corrected & Workspace Synchronised *(Phase 2 NOT Approved Yet; Zero Deployments / Zero Cloud Resource Creation)*  
**Synchronised Source Snapshot:** `origin/clinicqueue-licensed` @ **`0e10a37aef369491841a0d0ffea3a6c6c8449c3f`** (`billionscapital369-work/CLINICQUEUE_GOOGLE_STUDIO_V2`)  
**Previous Workspace Snapshot Replaced:** `origin/main` @ `4b548fcaf48f68f440e786df7a3bc092418e7b85`  
**Untouched External System:** Master Licence Control (`svanam-clinicqueue-control`, `/master-dashboard/`, `https://clinicqueue-license-api.billionscapital369.workers.dev`)

---

## 1. File-by-File Source Synchronisation & Conflict Report (`clinicqueue-licensed` @ `0e10a37aef`)

Workspace files have been synchronised inside Google AI Studio from `origin/clinicqueue-licensed` (`0e10a37aef369491841a0d0ffea3a6c6c8449c3f`) while keeping the separate AI Studio web codebase (`/src/`), `/master-dashboard/`, and Firebase config files intact.

### 1.1 Android Files Synchronised (`19` Updated + `1` New File)

| File Path | Action Taken | Exact Change Synchronised from `0e10a37aef` |
|---|---|---|
| `app/build.gradle.kts` | Synchronised | Incremented `versionCode` `3 -> 4`, `versionName` `"1.2" -> "1.3"`; preserved `applicationId = "com.aistudio.clinicqueue.mvrkpx"`, `namespace = "com.example"`, `minSdk = 24`, `targetSdk = 36`. |
| `app/google-services.json` | Synchronised | Restored all **17** Android OAuth (`client_type: 1`) SHA-1 certificate hashes for `com.aistudio.clinicqueue.mvrkpx` (+4 entries over `main`: `f24e8c9a...`, `9341ca87...`, `8ed02e53...`, `99dad59b...`). |
| `app/src/main/java/com/example/ui/admin/AdminAppearanceSection.kt` | **Created (New)** | Added Admin Appearance UI (`AdminAppearanceSectionCard`) with 6 theme swatch previews and owner/admin permission gating. |
| `app/src/main/java/com/example/ui/theme/Theme.kt` | Synchronised | Restored 4 synced themes (`teal`, `chocolate-citrus`, `modern-vibrant`, `gold-navy`), `ClinicThemeOptions`, `clinicLightColorScheme`, and `clinicDarkColorScheme`. |
| `app/src/main/java/com/example/domain/ClinicModels.kt` | Synchronised | Added `themeId: String = "teal"` to `Clinic`. (`QueueBusinessRules.kt` & `LicenseSessionEvaluator.kt` were already byte-identical.) |
| `app/src/main/java/com/example/data/ClinicRepository.kt` | Synchronised | Sets `"themeId" to "teal"` on clinic creation; adds `updateClinicThemeSettings(clinicId, themeId)`. |
| `app/src/main/java/com/example/viewmodel/ClinicViewModel.kt` | Synchronised | Adds `updateClinicTheme(clinic, themeId)` with busy guard and user feedback messages. |
| `app/src/main/java/com/example/MainActivity.kt` | Synchronised | Binds reactive `activeThemeId` from `selectedClinic?.themeId` and restores offline banner `"Offline — showing saved queue; booking needs internet"` + **`Retry`** action (`viewModel::retryConnection`). |
| `app/src/main/java/com/example/ui/admin/ClinicAdminScreen.kt` | Synchronised | Adds 6th tab **`Appearance`** (`admin_tab_appearance`), wires `onSelectTheme`, and embeds `AdminQueueMonitorCard` in Setup tab (`adminSection == 0`). |
| `app/src/main/java/com/example/ui/admin/ClinicSetupAndProfileSection.kt` | Synchronised | Encodes `?clinicId=${Uri.encode(clinic.id)}` in Patient Portal share URL & printed QR; enables `cropToSquare = true` on clinic logo picker. |
| `app/src/main/java/com/example/util/ImageEncodingHelper.kt` | Synchronised | Single-stream URI `ByteArray` read (eliminates double-open failures on content providers), `cropToSquare` transform, and `[84, 74, 64, 54, 44]` JPEG ladder. |
| `app/src/main/java/com/example/ui/admin/AdminDoctorsSection.kt` | Synchronised | Responsive single-line weight/width layout refinements preventing vertical currency/button wrapping. |
| `app/src/main/java/com/example/ui/admin/AdminDoctorStatusAndReceptionistsSection.kt` | Synchronised | Preserves `todayKey`-filtered live monitor and single-line chip layout fixes. |
| `app/src/main/java/com/example/ui/admin/AdminOutreachAndDriveSection.kt` | Synchronised | Layout/overflow fixes matching `clinicqueue-licensed`. |
| `app/src/main/java/com/example/ui/doctor/DoctorDashboardScreen.kt` | Synchronised | Responsive button/status wrapping fixes matching `clinicqueue-licensed`. |
| `app/src/main/java/com/example/ui/patient/PatientBookingScreen.kt` | Synchronised | Layout/card text wrapping fixes matching `clinicqueue-licensed`. |
| `app/src/main/java/com/example/ui/receptionist/DailyCollectionSection.kt` | Synchronised | Currency/metric alignment fixes matching `clinicqueue-licensed`. |
| `app/src/test/java/com/example/ExampleRobolectricTest.kt` | Synchronised | Robolectric `@Config(sdk = [35])` CI fix. |
| `app/src/test/java/com/example/LicenseSessionTest.kt` | Synchronised | Robolectric `@Config(sdk = [35])` CI fix. |

### 1.2 Backend, Patient PWA, Rules, Workflows & Docs Synchronised

| File Path | Action Taken | Exact Change Synchronised from `0e10a37aef` |
|---|---|---|
| `clinic-api/package.json` & `clinic-api/package-lock.json` | Synchronised | Includes `src/firestore-rest.js` syntax check in `npm test` + pinned lockfile. |
| `clinic-api/src/index.js` | Synchronised | Adds `themeId` to public clinic fields, `routeDataWithEdgeCache` (`90s` doctors / `45s` availability TTL), and doctor directory diagnostics. |
| `clinic-api/src/firestore-rest.js` | Synchronised | Adds paginated `listClinicCollection`, canonical `DR001` fallback suppression, and 404/error diagnostics. |
| `patient-pwa/src/App.tsx`, `patient-pwa/src/style.css`, `patient-pwa/package-lock.json` | Synchronised | Adds `?clinicId=` query selection, `VITE_DEFAULT_CLINIC_ID` support, `data-theme` synced CSS variables, 4 languages (`EN/KN/HI/MR`), session retry backoff, and doctor search. |
| `functions/index.js`, `functions/clinic-profile-core.js` *(New)*, `functions/test/clinic-profile-core.test.js` *(New)* | Synchronised | Adds `getPatientClinicProfile` & `listPatientClinicProfiles` public-allowlist callables + unit tests. |
| `firestore.rules` & `firestore.test.js` | Synchronised | Adds `themeId in ['teal', 'chocolate-citrus', 'modern-vibrant', 'gold-navy']` schema validation & rule tests. |
| `docs/CLINICQUEUE_SYSTEM_ARCHITECTURE.md` | **Created (New)** | Upstream system architecture reference document preserved verbatim. |
| `.env.example` | Synchronised | Updates blank `FIRESTORE_DATABASE_ID=` to public DB ID `ai-studio-android-clinicqu-d90fe0ba-7acf-428e-ac17-bb65b0b1aa0f` (zero secrets). |
| `.github/workflows/cloudflare-clinic-api-deploy.yml` *(New)* + 6 updated workflows | Synchronised | Adds Cloudflare Clinic API deploy workflow (`clinicqueue-ci.yml`, `clinicqueue-debug-apk.yml`, `clinicqueue-licensed-release.yml`, `clinicqueue-production.yml`, `firebase-hosting-deploy.yml`, `firebase-licensed-rules-deploy.yml`). |

### 1.3 Conflicts & Intentionally Preserved / Excluded Files

| Path(s) | Classification | Resolution Taken & Rationale |
|---|---|---|
| `README.md` | **Conflict** | Kept workspace AI Studio Vite `README.md` untouched (upstream `0e10a37aef` `README.md` documents the earlier Firebase-track repo). Listed here without overwriting either track's docs silently. |
| `src/**`, `package.json`, `index.html`, `tsconfig.json`, `tsconfig.tsbuildinfo`, `vite.config.ts`, `bun.lock` | **Dual-Codebase Conflict** | Root `/src/` is the AI Studio multi-role Vite React web app (including `buildSeededLocalDb()` fallback in `/src/services/clinicRepository.ts`), whereas `/patient-pwa/` is upstream's patient-only PWA. Both preserved untouched; `/src/` fallback remains intact until Phase 2 approval. |
| `.env.example` | **Minor Diff Conflict (Resolved)** | `0e10a37aef` populates `FIRESTORE_DATABASE_ID`; workspace had it empty. Synced from `0e10a37aef` (verified no secrets present). |
| `master-dashboard/package-lock.json` | **Boundary Exclusion** | Present on `0e10a37aef`, intentionally NOT modified so `/master-dashboard/` remains 100% untouched. |
| `hs_err_pid5212.log`, `replay_pid5212.log` | **Artifact Exclusion** | Upstream `0e10a37aef` accidentally committed HotSpot JVM crash dumps (`~340 KB`); excluded from workspace copy. |
| `clinic-api/test/booking-consistency-design.test.js` | **Added Verification Test** | Offline Phase-1 simulation test verifying DO+D1 booking consistency invariants & Master Licence states (zero changes to `clinic-api/src/*`). |
| `docs/CLOUDFLARE_MIGRATION_ARCHITECTURE_AND_AUDIT.md` | **Workspace-Only Doc** | This Phase 1 audit & architecture specification document. |

---

## 2. Corrected Cloudflare Free-Plan Storage & Resource Limits

*Source verified against Cloudflare official documentation (`developers.cloudflare.com`):*

| Service | Free-Plan Account-Wide Limit | Free-Plan Per-Object / Per-DB Limit | Operational & Billing Notes |
|---|---|---|---|
| **Cloudflare D1** | **5 GB total account storage**; **5,000,000 rows read/day**; **100,000 rows written/day**; max **10 databases/account** | **500 MB maximum storage per database** | Free-tier **7-day Time Travel** included. Index reads/writes count toward row read/write totals. If a single DB exceeds 500 MB, shard by clinic cohort or clean closed archives (total stays <= 5 GB account-wide). |
| **Durable Objects (SQLite)** | **5 GB account-wide SQLite storage**; **100,000 requests/day**; **13,000 GB-s/day duration** | **1 GB maximum storage per Durable Object instance (`SQLITE_FULL`)** *(10 GB/object requires Workers Paid GA)* | Outgoing WebSocket pushes & `setWebSocketAutoResponse()` pings cost **0 DO requests**. Incoming client WS messages meter at **20:1** (`<= 20` msgs = 1 DO req). Hibernated idle WS time = **0 GB-s**. Each `ClinicQueueRoom` compacts historical appointments >24h old out of DO SQLite into D1, keeping per-DO size **< 5 MB** (`< 0.5%` of the 1 GB per-object limit). |
| **Cloudflare Workers** | **100,000 requests/day** (resets `00:00 UTC`) | `10 ms` CPU time/req; `128 MB` RAM; `50` subrequests/req | Edge Cache API reads cost Workers request invocations but avoid D1 row reads. |
| **Workers KV** | **1 GB storage**; `100,000` reads/day; **1,000 writes/deletes/lists/day** | `25 MB` max value | **Strict constraint:** Never store sessions, queue state, or per-clinic 60s refreshes in KV (which would exceed 1,000 writes/day at 20 clinics). |
| **Cloudflare Pages** | Unlimited static bandwidth/requests | `500` builds/month | Serves Patient PWA + Web Portal static bundles at zero Worker cost. |
| **Cloudflare R2** | **Excluded (0 usage)** | — | Requires credit card / billing activation; prohibited. |

---

## 3. Recalculated Free-Plan Capacity Estimates (`1`, `10`, and `20` Clinics) — `[ESTIMATE / UNTESTED]`

> **Mandatory Disclaimer:** **No clinic capacity (`1`, `10`, or `20` clinics) is claimed as supported in production without load-test evidence** against deployed Workers, Durable Objects, and D1. Every traffic, row, and compute figure below is an analytical `[UNTESTED ASSUMPTION]`.

### 3.1 Explicit Per-Clinic Daily Workload Assumptions `[UNTESTED ASSUMPTION]`
Per busy clinic operating day (10 hours, 6 days/week):
- **Clinic Staff & Patients:** `2` doctors, `2` receptionists, `1` admin, `80` patients/day (`50` online bookings + `30` walk-ins), average `8` queue/consultation/payment mutations per patient.
- **Patient PWA (WebSocket-First + Edge Cache):** ~`120` page opens/day (`50` bookers + `70` check-ins; static assets on Pages = `0` Worker req), ~`1` WS upgrade/patient session, max ~`2` HTTP fallback `GET /appointments/:id` polls/patient when mobile browsers suspend tabs (`~160` fallback polls), `30` retries/day. *(Note: Replacing WebSocket push with 30-second Patient PWA polling for 40 patients × 45 min would add `~3,600 req/clinic/day`, pushing 20 clinics past `128,000 req/day` > 100k limit — therefore **WebSocket Hibernation push is mandatory**).*
- **Android App Activity:** `~30` patient opens + `1` waiting-room kiosk + `4` staff devices = `~170` API/WS requests/clinic/day + `~20` retries.
- **Doctor & Receptionist Operations:** `~40` session refreshes + `~640` call-next / in-consult / complete / absent / walk-in / payment confirmations + `~40` register/schedule updates + `20` retries.
- **Admin Activity:** `~120` requests/day (clinic/doctor edits, theme, live monitor, campaign creation).
- **WebSocket Connections & Messages:** Peak `~40` concurrent hibernated WebSockets/clinic; `~2,000` incoming client app frames/acks/day (`20:1` DO metering = `100 DO req`); `~8,000` server broadcasts (`0` DO req); auto-response keepalive pongs (`0` DO req).
- **DO Alarms:** `~20` simulated transient D1-outbox retry alarms/day + `1` nightly DO compaction alarm (`21` DO req/clinic/day).
- **Master Licence Checks:** Cached per deployment `CLINIC_LICENCE_KEY` in isolate RAM + `D1 licence_verification_cache` (or 1 shared KV key refreshed max every `300s` = `<= 288 writes/day` account-wide, independent of clinic count!).
- **Exports & Reporting:** `1` daily collection summary + `2` CSV/JSON directory backups/day (`~20` Worker req; `~15,000` D1 rows read).
- **D1 Index Amplification Accounted For:** Assuming `3` secondary indexes on `appointments`, each `INSERT` consumes `~4` D1 rows written and each indexed `UPDATE` consumes `~2` D1 rows written.
- **Target Operating Safety Margin:** **Minimum `30%` headroom** (`<= 70%` utilization of every Free-plan ceiling).

### 3.2 Recalculated Daily Capacity Matrix (`[ESTIMATE / UNTESTED]`)

| Resource Metric | Per-Clinic Daily Est. | `1` Clinic | `10` Clinics | `20` Clinics | Free-Plan Ceiling | Max Utilization @ `20` Clinics | Safety Margin @ `20` Clinics (`>= 30%` req.) |
|---|---|---|---|---|---|---|---|
| **Active Staff / Patients / Day** | `5` staff / `80` pts | `5` / `80` | `50` / `800` | `100` / `1,600` | — | — | — |
| **Peak Concurrent WebSockets** | `~40` | `~40` | `~400` | `~800` | Account I/O | Healthy *(Hibernated)* | — |
| **Workers HTTP + WS Upgrade Req** | `~2,800` | `~2,800` | `~28,000` | **`~56,000`** | `100,000 / day` | **`56.0%`** | **`44.0%` PASS** |
| **Durable Object Requests** *(incl. 20:1 WS & alarms)* | `~1,150` | `~1,150` | `~11,500` | **`~23,000`** | `100,000 / day` | **`23.0%`** | **`77.0%` PASS** |
| **DO Compute Duration** *(Hibernated @ 128 MB)* | `~15 GB-s` | `~15 GB-s` | `~150 GB-s` | **`~300 GB-s`** | `13,000 GB-s / day` | **`2.3%`** | **`97.7%` PASS** |
| **D1 Rows Written** *(with index write amp.)* | `~1,900` | `~1,900` | `~19,000` | **`~38,000`** | `100,000 / day` | **`38.0%`** | **`62.0%` PASS** |
| **D1 Rows Read** *(composite index + 90s/45s edge cache)* | `~140,000` | `~140,000` | `~1,400,000` | **`~2,800,000`** | `5,000,000 / day` | **`56.0%`** | **`44.0%` PASS** |
| **Workers KV Writes** *(shared licence key, 5-min TTL)* | `<= 288` *(shared)* | `<= 288` | `<= 288` | **`<= 288`** | `1,000 / day` | **`28.8%`** | **`71.2%` PASS** |
| **D1 Cumulative Storage (1 Year)** | `~17 MB/yr` | `~17 MB` | `~170 MB` | **`~340 MB`** | `500 MB/DB` (`5 GB` acct) | **`68.0%` of 1 DB (`6.8%` acct)** | **`32.0%` of 1 DB (`93.2%` acct) PASS** |
| **DO SQLite Storage (Active-Day)** | `< 5 MB/DO` | `< 5 MB` | `< 50 MB` | **`< 100 MB`** | `1 GB/DO` (`5 GB` acct) | **`< 0.5%` / DO (`2%` acct)** | **`> 98%` PASS** |

**Scaling Note & Safe Failure Threshold:** Under these untested assumptions, `~20` busy clinics sits at **`56–68%` utilization (`>= 32%` margin)** only if: (1) WebSocket push is active (never polling-only), (2) base64 media sits in isolated `clinic_media` cached at the edge, (3) every query hits a composite `(clinic_id, operating_date, ...)` index, and (4) KV writes stay capped `<= 288/day` (or licence cache moves to D1). If any quota circuit breaker trips, Workers fail closed (`HTTP 503 FREE_PLAN_CAPACITY_LIMIT`, `bookingConfirmed: false`) and never silently confirm or lose a booking.

---

## 4. Authoritative DO SQLite + Synchronised D1 Booking Consistency Design & Verification

### 4.1 Ownership Split & Guarantees
1. **Authoritative Source of Truth (`ClinicQueueRoom` DO SQLite):** Owns active-day `do_queue_counters`, `do_appointments`, `do_idempotency`, `do_doctor_state`, and `do_d1_outbox`. Single-threaded serialization + synchronous ACID `transactionSync` guarantees sequential tokens with zero double-allocation.
2. **Synchronised Reporting & Query Projection (`D1`):** Holds historical & cross-clinic relational state (`appointments`, `queue_counters`, `booking_idempotency`, `daily_register_closures`, `audit_logs`, exports).
3. **Hard Invariants:**
   - **Never issue booking confirmation before DO `transactionSync` commits.** Any failure prior to commit throws `bookingConfirmed: false` with zero counter increments.
   - **Never allocate a second queue number for the same idempotent request.** Identical requests match `do_idempotency` inside `transactionSync` and return `{ appointmentId, queueNumber, queueLabel, bookingRef, reused: true }`.

### 4.2 Failure & Recovery Matrix

| Failure Scenario | System State & Recovery Protocol |
|---|---|
| **1. DO Restart / Eviction** | Persisted DO SQLite tables survive eviction. On cold wake-up (`!hydratedDates.has(operatingDate)`), DO first merges any missing historical/today rows from D1 into `do_appointments`/`do_queue_counters`/`do_idempotency` *without clobbering uncommitted DO rows*, then drains any `PENDING` rows in `do_d1_outbox` before accepting new bookings. |
| **2. D1 Failure (`D1_ERROR` / Timeout / Quota)** | *Pre-transaction:* Circuit breaker returns `HTTP 503` (`bookingConfirmed: false`). *Post-DO commit:* DO transaction stays durably committed (`do_appointments` + `do_d1_outbox` `status = 'PENDING'`); response includes `bookingConfirmed: true, d1Synced: false, syncState: "PENDING_D1"`. DO schedules exponential backoff alarm (`2s -> 4s -> 8s ... max 60s`) calling `flushOutboxToD1()` until D1 succeeds. |
| **3. Response / Gateway Timeout After DO Commit** | Client retries the exact request -> hits `do_idempotency` inside DO -> receives exact original `queueNumber`, `bookingRef`, and `reused: true`, and triggers an immediate `flushOutboxToD1()` check. |
| **4. Concurrent Duplicate Retry** | Single-threaded DO request queue serializes requests for the clinic -> Request A commits `Q-N` + `do_idempotency` -> Request B immediately enters `transactionSync`, matches `do_idempotency`, and returns `Q-N` (`reused: true`). |
| **5. Partial D1 Batch Synchronisation** | Outbox statements execute in `env.DB.batch([...])` using deterministic `op_id` and monotonic sequence guard (`ON CONFLICT(id) DO UPDATE ... WHERE excluded.do_seq >= appointments.do_seq`). Replaying a partially committed batch is 100% idempotent and cannot regress a newer state (e.g., `COMPLETED` back to `WAITING`). |

### 4.3 Exact Pending vs Synchronised Read Semantics by Application Role

| Role | Today's Active Queue (`operating_date == today`) | Historical Dates & Reports (`operating_date < today` / Analytics / Closure) |
|---|---|---|
| **Patient** *(PWA & Android)* | Ticket lookup & WS stream read from **DO authoritative state**. Immediately reflects newly committed `PENDING_D1` bookings with no missing-token gap. | Reads past completed/cancelled appointments from **D1** (`syncState: "SYNCED"`). |
| **Doctor** *(Android & Web)* | Live doctor queue & consultation progression read from **DO authoritative state** + WS push, seeing every pending-D1 walk-in/online/reassigned patient immediately. | Reads past schedule history & monthly counts from **D1**. |
| **Receptionist** *(Android & Web)* | Desk queue registration, payment mark, and walk-ins read/write against **DO authoritative state**. | **Daily Register Closure** runs `flushOutboxToD1()` first and **refuses closure (`HTTP 503 OUTBOX_PENDING_RECONCILIATION`) if `pendingCount > 0`**, ensuring D1 daily cash/UPI sums match DO 100%. |
| **Clinic Admin** *(Android & Web)* | Live `AdminQueueMonitorCard` reads from **DO authoritative state**. | Multi-day analytics & JSON/CSV backups trigger an inline `flushOutboxToD1()` first; if D1 still has pending rows, output explicitly carries `consistencyState: "PARTIAL_DO_PENDING"` and `pendingOutboxCount`. |

### 4.4 Offline Executable Design Verification (`clinic-api/test/booking-consistency-design.test.js`)
Added and executed via `cd clinic-api && npm test` (**`39/39` passing**, zero runtime edits to `src/`):
- Verified pre-commit capacity/quota/abort rejections allocate 0 queue numbers and return `bookingConfirmed: false`.
- Verified concurrent race & post-commit timeout retries return identical `queueNumber` + `bookingRef` with `reused: true`.
- Verified transient D1 outage marks `PENDING_D1`, preserves DO authoritative reads for Patient/Doctor/Receptionist, blocks unsafe daily register closure (`OUTBOX_PENDING_RECONCILIATION`), shows `PARTIAL_DO_PENDING` to Admin, schedules DO alarm backoff, and converges to `SYNCHRONISED` on alarm retry.
- Verified partial batch crash + DO eviction recovery maintains monotonic `COMPLETED` state and sequential counter continuity (`Q-1 -> Q-2 -> Q-3`).

---

## 5. Master Licence API Contract Verification (Untouched External System)

- **Endpoint Verified:** `POST https://clinicqueue-license-api.billionscapital369.workers.dev` (`Content-Type: application/json`)
- **Request Body:** `{ "projectId": "<CLINIC_PROJECT_ID>" }` (format enforced by Master Dashboard & API: `/^[a-z][a-z0-9-]{4,29}$/`).
- **Exact Response Fields:** `valid` (`boolean`), `status` (`"ACTIVE" | "PAUSED" | "EXPIRED" | "NOT_FOUND" | "INVALID_REQUEST"`), `licenseType` (`"TRIAL" | "LIFETIME"`, present on valid/licensed records), `expiresAt` (`string | null`, ISO-8601 UTC timestamp on `TRIAL`, `null` on `LIFETIME`).

| Test Case / Licence State | Verification Method | Exact HTTP & JSON Observed / Verified | Clinic API Disposition |
|---|---|---|---|
| **`ACTIVE` (`TRIAL`)** (`gen-lang-client-0473210133`) | **Live Read-Only Probe** + Unit Test | `HTTP 200` `{"valid":true,"status":"ACTIVE","licenseType":"TRIAL","expiresAt":"2027-03-13T10:00:49.495Z"}` | Allowed (`licensed: true`); <=15-day expiry reminder |
| **`NOT_FOUND`** (`audit-nonexistent-project-000`) | **Live Read-Only Probe** + Unit Test | `HTTP 200` `{"valid":false,"status":"NOT_FOUND"}` | Blocked (`HTTP 403 LICENSE_NOT_FOUND`) |
| **`INVALID_REQUEST`** (`__audit_nonexistent_project__` / `{}`) | **Live Read-Only Probe** + Unit Test | `HTTP 200` `{"status":"INVALID_REQUEST","valid":false}` (bad chars); `HTTP 400` `{"valid":false,"status":"INVALID_REQUEST"}` (empty `{}`) | Blocked fail-closed (`LICENSE_NOT_ACTIVE`) |
| **`ACTIVE` (`LIFETIME`)** | **Unit Contract Test** (`license-session.test.js` + design suite) | `{"valid":true,"status":"ACTIVE","licenseType":"LIFETIME","expiresAt":null}` | Allowed (`licensed: true`, `expiresAt: null`) |
| **`PAUSED`** | **Unit Contract Test** (no live DB mutation allowed) | `{"valid":false,"status":"PAUSED","licenseType":"TRIAL","expiresAt":"..."}` | Blocked (`HTTP 403 LICENSE_PAUSED`) |
| **`EXPIRED`** | **Unit Contract Test** (explicit `EXPIRED` & stale `ACTIVE` past `expiresAt`) | `{"valid":false,"status":"EXPIRED","licenseType":"TRIAL","expiresAt":"<past>"}` | Blocked (`HTTP 403 LICENSE_EXPIRED`) |
| **Upstream Outage / 503** | **Unit Contract Test** (`fetchAndVerifyMasterLicense`) | Network exception or HTTP `>= 500` | Fail-closed (`HTTP 503 LICENSE_SERVICE_UNAVAILABLE`) |

---

## 6. Android `targetSdk = 36` Queue Monitoring & Voice Alert Rules (Preserved)
- `FOREGROUND_SERVICE_DATA_SYNC` enforces a **6-hour / 24-hour cumulative cap** on Android 15/16 (`RemoteServiceException` on timeout) and is disallowed by Google Play policy for persistent background sockets.
- **Compliant Zero-FCM Design:** (1) Foreground in-app OkHttp WebSocket + `KannadaVoiceAlertHelper` TTS while open, (2) Opt-in `specialUse` Foreground Service (`PROPERTY_SPECIAL_USE_FGS_SUBTYPE` + `onTimeout()` teardown + auto-stop on terminal status + Play Console App Content declaration & demo video), and (3) `WorkManager` >= 15-min safety-net fallback, with mandatory UI disclosure covering Force-Stop, device reboot (`BOOT_COMPLETED` FGS restrictions), OEM battery killers, and silent/vibrate ringer mode.

---

## 7. Complete Environment Variable Inventory (Audit Reference — No Secrets Requested)

| Variable Name | Purpose | Public vs Secret | Placement | Dev / Prod | Omissible in Audit? |
|---|---|---|---|---|---|
| `CLINIC_LICENCE_KEY` *(formerly `CLINIC_PROJECT_ID`)* | Project/licence identifier sent to Master Licence API (`{ projectId }`) | Public ID | Cloudflare Worker `[vars]` | Both | Yes |
| `MASTER_LICENSE_API_URL` | Untouched Master Licence Worker endpoint | Public Config | Cloudflare Worker `[vars]` | Both | Yes |
| `ALLOWED_ORIGINS` *(replaces `ALLOWED_PWA_ORIGIN`)* | Comma-separated CORS allowlist (Pages PWA, Web Portal, localhost) | Public Config | Cloudflare Worker `[vars]` | Both | Yes |
| `FIRESTORE_DATABASE_ID` | Transitional read-only source DB ID (retired post-cutover) | Public Binding | `.env.example`, Worker `[vars]`, CI | Transition | Yes |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Transitional read-only Firestore migration credential (retired post-cutover) | **Private Secret** | Cloudflare Worker Secret | Transition | Yes |
| `SESSION_JWT_SECRET` | HS256/Ed25519 signing key for first-party access & guest JWTs | **Private Secret** | Cloudflare Worker Secret / `.dev.vars` | Both | Yes |
| `TOKEN_PEPPER` | Server pepper for hashing refresh & guest lookup tokens | **Private Secret** | Cloudflare Worker Secret / `.dev.vars` | Both | Yes |
| `GOOGLE_OAUTH_CLIENT_ID` *(Optional)* | Direct Google OIDC sign-in client ID if retained alongside email/password | Public Config | Worker `[vars]`, Android, Pages | Optional | Yes |
| `VITE_CLINIC_API_URL` | Base HTTPS/WSS URL for Patient PWA & Web Portal | Public Config | Pages / AI Studio Env / GitHub Vars | Both | Yes |
| `VITE_DEFAULT_CLINIC_ID` | Default clinic ID (`l3oVt9DgQwUmrSFaWxrA`) when `?clinicId=` absent | Public Config | Pages / GitHub Vars | Both | Yes |
| `VITE_CLINIC_LICENCE_KEY` | Optional web session verification licence key | Public Config | Pages / AI Studio Env | Both | Yes |
| `VITE_FIREBASE_*` (5 vars) | Transitional Firebase client SDK vars (retired post-cutover) | Public Config | `.env.example`, Pages, CI | Transition | Yes |
| `ANDROID_API_BASE_URL` | Cloudflare Worker HTTPS/WSS URL compiled into Android `BuildConfig` | Public Config | Gradle / GitHub Vars | Both | Yes |
| `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` | Wrangler deployment credentials for CI | **Secret** (`TOKEN`) / Public (`ACCOUNT_ID`) | GitHub Actions Secrets / Vars | Prod / CI | Yes |
| `ANDROID_KEYSTORE_*`, `LICENSED_RELEASE_*`, `ANDROID_DEBUG_KEYSTORE_*` | Android APK release/debug signing secrets | **Private Secrets** | GitHub Actions Secrets | CI / Prod | Yes |
| `GOOGLE_SERVICES_JSON_BASE64`, `FIREBASE_SERVICE_ACCOUNT` | Legacy Firebase CI deployment secrets (retired post-cutover) | **Private Secrets** | GitHub Actions Secrets | Transition | Yes |
| `VITE_MASTER_*`, `MASTER_FIREBASE_SERVICE_ACCOUNT` | Untouched Master Licence Control configuration | Public + **Secret** | Master CI / Hosting | Master Only | Yes |

---

## 8. Execution Gate
- **Current Status:** Phase 1 complete. `/tmp/cq-sync` clean-up verified, workspace synchronised to `0e10a37aef369491841a0d0ffea3a6c6c8449c3f`, `clinic-api` (`39/39` tests) and `functions` (`3/3` tests) passing locally, zero deployments or live mutations performed, and `/src/services/clinicRepository.ts` fallback left intact.
- **Next Gate:** Waiting for explicit user approval before beginning Phase 2.
