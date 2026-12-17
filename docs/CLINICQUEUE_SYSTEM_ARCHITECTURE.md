# ClinicQueue — Complete System Architecture, Ownership & Database Schema

**Document status:** Repository-audited architecture baseline  
**Audited branch:** `clinicqueue-licensed`  
**Audited commit:** `cbc22b266398501cd65bc2ad008b16b0ef40f9f6`  
**Prepared:** 17 December 2026

> This document describes the implementation visible in this repository and the deployment configuration recorded in source. It does not claim access to private cloud-console settings, GitHub Actions secret values, service-account JSON, Cloudflare secret values, or the external master-licence Worker source. Items marked **VERIFY** require a console or deployment check.

---

## 1. System at a glance

ClinicQueue is a multi-client clinic queue and appointment system. It has a clinic-owned Firebase project for operational data and a separate master-control Firebase project for licence records.

| Layer | Product / service | Current configured identity |
|---|---|---|
| Source control | GitHub | `billionscapital369-work/CLINICQUEUE_GOOGLE_STUDIO_V2` |
| Release/integration branch | GitHub branch | `clinicqueue-licensed` |
| Android client | Kotlin / Jetpack Compose | `com.aistudio.clinicqueue.mvrkpx`, version 1.3, code 4 |
| Patient web client | React + TypeScript + Vite PWA | Firebase Hosting project `gen-lang-client-0473210133` |
| Clinic operational backend | Firebase | Project `gen-lang-client-0473210133` |
| Operational database | Cloud Firestore | Database `ai-studio-android-clinicqu-d90fe0ba-7acf-428e-ac17-bb65b0b1aa0f` |
| Callable backend | Firebase Cloud Functions v2 | Region `asia-south1`, Node.js 20 |
| Clinic API / edge layer | Cloudflare Worker | `clinicqueue-licensed-clinic-api` |
| Clinic API URL | Cloudflare Worker | `https://clinicqueue-licensed-clinic-api.ezygames1234.workers.dev` |
| Licence master UI | React + TypeScript + Vite | Separate Firebase project `svanam-clinicqueue-control` |
| Licence master Hosting site | Firebase Hosting site ID | `svanam-clinicqueue-control` |
| Licence master database | Firebase/Firestore in master project | UI reads/writes top-level `licenses` collection |
| Licence verification service | External Cloudflare Worker | `https://clinicqueue-license-api.billionscapital369.workers.dev` |
| Cloudflare account | Cloudflare | Account ID `d46f7a3a2dd6ab99aab4feaa64c8b8a4` |

### High-level architecture

```mermaid
flowchart TD
  A[Android app: Admin / Doctor / Receptionist / Patient] -->|Firebase Auth + Firestore| F[(Clinic Firebase project)]
  A -->|Licence session / selected API operations| W[Cloudflare Clinic API]
  P[Patient PWA: desktop + mobile] -->|Firebase Auth + Firestore listeners| F
  P -->|Clinic directory, doctors, availability, bookings| W
  F --> CF[Firebase Cloud Functions]
  CF -->|Check master licence| L[Master Licence Worker]
  W -->|Verify Firebase ID token| W
  W -->|Verify clinic licence| L
  W -->|Firestore REST using service identity| F
  M[Master Licence Dashboard] -->|Master admin sign-in| MF[(Master Firebase project)]
  MF -->|licenses collection| L
```

The diagram is logical: the exact runtime route used by a client depends on the feature. Android also uses direct Firestore access; the PWA combines API reads with direct real-time Firestore listeners.

---

## 2. Frontend applications

### 2.1 Android application

- Package: `com.aistudio.clinicqueue.mvrkpx`
- Namespace: `com.example`
- Minimum Android SDK: 24
- Target SDK: 36
- Current Gradle version metadata: `versionName 1.3`, `versionCode 4`
- UI: Kotlin, Jetpack Compose.
- Main entry: `app/src/main/java/com/example/MainActivity.kt`
- Data access: `app/src/main/java/com/example/data/ClinicRepository.kt`
- Models: `app/src/main/java/com/example/domain/ClinicModels.kt`
- Licence session evaluation: `app/src/main/java/com/example/domain/LicenseSessionEvaluator.kt`

Application roles represented in the domain model:
- ADMIN — clinic owner/admin controls, clinic setup, staff, doctors, queue, reports and appearance.
- DOCTOR — own queue, patient progression, availability and consultation status.
- RECEPTIONIST — queue registration/management and payment/collection tasks permitted by role.
- PATIENT — appointment booking and queue/status features exposed by the Android patient UI.

Google sign-in is used. Firebase Authentication identifies the user; Firestore rules and server-side checks determine what the user can access. Role membership is based on UIDs stored on the clinic document and linked staff documents, not merely on a screen choice.

### 2.2 Patient PWA

- Source: `patient-pwa/`
- Framework: React + TypeScript + Vite.
- Hosting output: `patient-pwa/dist`
- Hosting project: `gen-lang-client-0473210133`
- Live URL previously confirmed: `https://gen-lang-client-0473210133.web.app`
- Firebase config is injected at build time using GitHub Actions repository/environment variables.
- Clinic API default: `https://clinicqueue-licensed-clinic-api.ezygames1234.workers.dev`

The PWA is responsive and intended for desktop and mobile browsers/installable PWA use. It obtains clinic and doctor directory data through the Clinic API, checks licence/session through `POST /v1/session`, and uses Firestore snapshot listeners for live availability and patient appointment status. Online booking is submitted to the Clinic API. The browser must not be treated as a trusted authority for queue allocation or licence status.

### 2.3 Master Licence Control dashboard

- Source: `master-dashboard/`
- Framework: React + TypeScript + Vite.
- Firebase project ID: `svanam-clinicqueue-control`
- Hosting site ID: `svanam-clinicqueue-control`
- Firebase Auth: email/password sign-in in the dashboard code.
- Dashboard authorisation check: signed-in UID must equal the build-time `VITE_MASTER_ADMIN_UID`.
- Configured master admin UID in the deployment workflow: `1ucCKq9OgoY9Ue0g7m9rcnf4E1W2`.
- Master dashboard manages only licence metadata; the UI explicitly describes clinic/patient data as remaining in each clinic Firebase project.

**Important:** The configured master admin UID is visible in the workflow, but the corresponding email address is not encoded in the repository. Do not assume it is the same as the clinic bootstrap admin email. Confirm the email by looking up this UID in Firebase Authentication for project `svanam-clinicqueue-control`.

---

## 3. Backend services and responsibilities

### 3.1 Clinic Firebase project

Project ID: `gen-lang-client-0473210133`  
Firestore database ID: `ai-studio-android-clinicqu-d90fe0ba-7acf-428e-ac17-bb65b0b1aa0f`  
Firestore location previously identified: `asia-southeast1`  
Cloud Functions region: `asia-south1`

Responsibilities:
- Firebase Authentication and user identity.
- Firestore operational records.
- Firestore Security Rules enforcement for direct client reads/writes.
- Callable Cloud Functions for trusted server operations.
- Firebase Hosting for the patient PWA.

### 3.2 Firebase Cloud Functions

Source: `functions/index.js`, Node.js 20, Functions v2, region `asia-south1`.

Exports found in source:
- `activateClinicLicense` — checks the master licence service and places short-lived ClinicQueue licence claims on the signed-in Firebase user.
- `createQueueBooking` — transactional queue allocation for online and walk-in bookings, duplicate/idempotency handling, capacity and availability checks, and payment-state handling.
- `sendQueueVoiceAlerts` — sends queue voice/push alert events using Firebase Messaging and clinic token records.
- `getPatientClinicProfile` — retrieves a clinic profile for the patient flow.
- `listPatientClinicProfiles` — lists active clinic profiles for the patient flow.

Licence claims created by Functions:
- `clinicqueue_license: true`
- `clinicqueue_project: gen-lang-client-0473210133`
- `clinicqueue_checked_at: <epoch milliseconds>`
- `clinicqueue_expires_at: <epoch milliseconds>`

The claim validity window is 20 minutes in the Functions implementation. The Firestore rules reject requests with absent, wrong-project or expired claims.

### 3.3 Cloudflare Clinic API Worker

Worker name: `clinicqueue-licensed-clinic-api`  
URL: `https://clinicqueue-licensed-clinic-api.ezygames1234.workers.dev`  
Configured account ID: `d46f7a3a2dd6ab99aab4feaa64c8b8a4`

Configured variables in `clinic-api/wrangler.toml`:
- `CLINIC_PROJECT_ID` = `gen-lang-client-0473210133`
- `FIRESTORE_DATABASE_ID` = clinic Firestore database ID above
- `MASTER_LICENSE_API_URL` = external master licence Worker URL
- `ALLOWED_PWA_ORIGIN` = `https://gen-lang-client-0473210133.web.app`

Secret expected by source (value is not in Git):
- `FIREBASE_SERVICE_ACCOUNT_JSON` — service-account JSON used by the Worker to access Firestore REST and mint Firebase custom tokens. Never put this value in source control.

Source routes confirmed in `clinic-api/src/index.js`:
- `GET /health` — readiness metadata.
- `POST /v1/session` — verifies Firebase ID token, checks project and master licence, and returns a licensed session/custom token flow.
- `GET /v1/clinics` — active clinic directory.
- `GET /v1/clinics/{clinicId}` — clinic profile.
- `GET /v1/clinics/{clinicId}/doctors` — active doctor directory.
- `GET /v1/clinics/{clinicId}/doctors/{doctorId}/availability/{dateKey}` — doctor/date availability.
- `GET /v1/clinics/{clinicId}/availability/{dateKey}` — clinic/date availability.
- `GET /v1/clinics/{clinicId}/appointments/{appointmentId}` — appointment lookup.
- `POST /v1/bookings/online` — online booking.
- `POST /v1/bookings/walk-in` — walk-in booking.
- `POST /v1/appointments/reassign` — appointment reassignment.

The Worker verifies Firebase ID tokens and licence status. The source has short-lived edge caching for public-ish doctor directory and availability responses; authentication/licence verification still runs on requests. Booking is transactionally revalidated against Firestore and must not rely on cached availability. Patient-specific appointment records and names must not be placed in shared edge caches.

### 3.4 Master Licence Worker

The clinic API and Functions both call:
`https://clinicqueue-license-api.billionscapital369.workers.dev`

The master Worker is the licence-verification boundary between clinic installations and the master licence register. Its source code is not present in this repository, so its internal authentication, database binding, cache duration, error handling and deployed version cannot be independently audited from this checkout.

**VERIFY:** identify the separate Cloudflare Worker project/repository and record its owner, deployment workflow, secrets, data source and backup/recovery process. Do not confuse this Worker with `clinicqueue-licensed-clinic-api`; they are two distinct services.

---

## 4. Master licence control — lifecycle and schema

### 4.1 Control plane separation

There are two different Firebase projects:

1. **Master/control project:** `svanam-clinicqueue-control` — stores licence records and runs the Master Licence Control dashboard.
2. **Clinic/tenant project:** `gen-lang-client-0473210133` — stores clinic profiles, doctors, receptionists, appointments, queues and patient-related operational data.

A clinic licence is keyed by the clinic's Firebase Project ID. The dashboard checks for duplicate project IDs before creating a licence. One project ID is intended to have one licence record.

### 4.2 Master Firestore schema

Collection: `licenses`  
Document ID: generated Firestore document ID (dashboard uses `addDoc`).

Fields written/used by dashboard source:

| Field | Type | Purpose |
|---|---|---|
| `clinicName` | string | Clinic display/legal name |
| `clinicEmail` | string | Clinic contact email |
| `clinicProjectId` | string | Exact clinic Firebase Project ID; unique by application logic |
| `licenseType` | string | `TRIAL` or `LIFETIME` |
| `status` | string | `ACTIVE`, `PAUSED`, or `EXPIRED` |
| `startsAt` | Firestore Timestamp | Licence start |
| `expiresAt` | Timestamp or null | Trial expiry; null for lifetime |
| `history` | array of maps | Administrative change history |
| `createdAt` | Firestore server timestamp | Creation time |

History entry fields:
- `action`: `CREATED`, `PAUSED`, `RESUMED`, `EXTENDED`, `REACTIVATED`, `UPGRADED_TO_LIFETIME`, or `EXPIRED`.
- `atIso`: ISO timestamp.
- `actorUid`, `actorEmail`: administrator identity recorded at action time.
- `summary`: human-readable audit note.
- `previousStatus`, `newStatus`.
- `previousType`, `newType`.
- `newExpiresAtIso`: ISO timestamp or null.

The dashboard supports create trial/lifetime, pause, resume/reactivate, expire, extend trial and upgrade to lifetime.

**Security note / VERIFY:** the dashboard has a client-side UID allow-check, but a browser check is not a security boundary. The repository does not include a master-project Firestore rules file. Confirm that the master project's deployed Firestore Rules permit licence reads/writes only to the authorised master administrator and deny all clinic users/public clients. Confirm the master Worker can read licence records without exposing master credentials to the browser.

### 4.3 Licence verification sequence

1. Clinic client signs in to clinic Firebase Authentication.
2. Client sends its Firebase ID token and expected project ID to the Clinic API `POST /v1/session` (or Android invokes `activateClinicLicense`).
3. Clinic API validates the Firebase token signature, issuer, audience, expiry and identity.
4. Clinic API calls the Master Licence Worker with the configured clinic Project ID.
5. Master Worker resolves the corresponding `licenses` record and returns licence validity/status/type/expiry.
6. Clinic API allows only a valid active licence. For its custom-token flow it signs a Firebase custom token using the clinic service-account identity and adds project-bound, 20-minute claims.
7. Android/PWA refreshes Firebase authentication with that custom token where required.
8. Firestore Rules and callable Functions enforce the project-bound claims and expiry. The booking Functions also check the claims before trusted operations.
9. If the licence is paused, expired, missing or belongs to a different project, licensed features are blocked.

The master licence status is authoritative. Client-side expiry display is informational only and must never be the sole enforcement.

---

## 5. Clinic Firestore database schema

Database: `ai-studio-android-clinicqu-d90fe0ba-7acf-428e-ac17-bb65b0b1aa0f`

### 5.1 Top-level collections

| Path | Purpose |
|---|---|
| `admins/{uid}` | Explicit administrator membership/allow-list |
| `clinics/{clinicId}` | Clinic/tenant root profile and role UID lists |

The security rules have a default deny-all rule. The bootstrap admin email in the rules is `ezygames1234@gmail.com` (verified email required) for the clinic project admin bootstrap path. This is separate from the master dashboard UID above.

### 5.2 Clinic root document: `clinics/{clinicId}`

Principal fields represented by the Kotlin model and Firestore Rules:

| Field | Type | Meaning |
|---|---|---|
| `ownerUid` | string | Clinic owner Firebase UID |
| `staffUids` | string[] | Clinic staff membership |
| `doctorUids` | string[] | Doctor UID membership |
| `receptionistUids` | string[] | Receptionist UID membership |
| `active` | boolean | Clinic active/inactive |
| `themeId` | string | `teal`, `chocolate-citrus`, `modern-vibrant`, `gold-navy` |
| `clinicName`, `townOrCity` | string | Clinic identity |
| `doctorName`, `doctorSpecialization` | string | Legacy/primary doctor profile fields |
| `logoImageData`, `upiQrImageData` | image data URL strings | Clinic logo/payment QR (size-limited by rules) |
| `address`, `contactNumber`, `whatsappNumber`, `email` | string | Contact details |
| `workingDays` | integer[] | Working weekdays |
| `workingHours` | string | Display schedule |
| `clinicInfo` | string | Clinic information |
| `setupCompleted` | boolean | Setup completion |
| `upiId`, `upiPayeeName` | string | Payment details |
| `minAdvanceInr` | integer | Minimum advance amount |
| `dailyCapacity` | integer | Daily queue capacity |
| `sundayClosed` | boolean | Sunday closure rule |
| `doctorLocationStatus` | enum string | Current clinic-level doctor location |
| `consultationStatus` | enum string | `NOT_STARTED`, `IN_PROGRESS`, `PAUSED`, `FINISHED` |
| `activeOperatingDate` | YYYY-MM-DD string | Active queue date |
| `currentQueueNumber` | integer | Current queue pointer |
| `currentAppointmentId` | string | Current appointment reference |
| `extendedHoursNote` | string | Extended-hours note |
| `driveConnected`, `autoBackupEnabled` | boolean | Drive backup settings |
| `driveAccountEmail`, `driveFolderName`, `driveLastBackupAt` | string | Backup metadata |
| `whatsappEnabled`, `voiceAlertsEnabled` | boolean | Notification settings |
| `whatsappApiKey` | string | Existing optional integration field; treat as secret and review storage/security before production |
| `createdAt`, `updatedAt` | Timestamp | Record timestamps |

### 5.3 Clinic subcollections

All paths below are under `clinics/{clinicId}/`.

| Subcollection | Document ID convention | Purpose / main fields |
|---|---|---|
| `doctors/{doctorId}` | `DR001`, `DR002`, … | Doctor profile: `doctorId`, `uid`, `email`, `name`, `specialization`, `qualification`, `contactNumber`, `active`, `isRemoved`, working days/times, current location/consultation/queue state, timestamps. `DR001` is reserved for the primary owner doctor. Removed doctors are retained/soft-removed to preserve history. |
| `receptionists/{receptionistId}` | generated or app-defined ID | Receptionist profile and linked UID/contact/active membership fields |
| `appointments/{appointmentId}` | generated Firestore ID | Patient booking and queue record; see detailed fields below |
| `availability/{dateKey}` | `YYYY-MM-DD` | Clinic-wide date availability: `clinicId`, `dateKey`, `status`, `returnDate`, `planGroupId`, `note`, `updatedByUid`, timestamps |
| `doctorAvailability/{doctorId}__{dateKey}` | e.g. `DR001__2026-12-18` | Per-doctor date availability: `clinicId`, `doctorId`, `dateKey`, `status`, `returnDate`, `planGroupId`, `note`, `updatedByUid`, timestamps |
| `queueCounters/{dateKey}` | `YYYY-MM-DD` | Transactional daily counter, including `lastQueueNumber` and `lastAppointmentId` |
| `idempotency/{key}` | stable generated booking key | Duplicate booking guard: appointment ID, queue number, date and booking identity metadata |
| `auditLogs/{logId}` | generated ID or named daily-close ID | Actor UID/role, action, target, details, timestamp |
| `patientDirectory/{recordId}` | generated ID | Clinic patient directory/contact/history summary |
| `patientTokens/{uid}` | patient Firebase UID | FCM/device token data for patient alerts |
| `voiceAlertLogs/{alertId}` | generated ID | Voice/push alert delivery/event history |
| `campaigns/{campaignId}` | generated ID | Clinic outreach/campaign records |

The source also references clinic-level collection names in role and feature flows. Treat the list above as the repository-verified application schema, not a claim that every clinic has every subcollection already created. Firestore creates subcollections/documents when the first record is written.

### 5.4 Appointment document

The Kotlin `Appointment` model defines these principal fields:

| Field group | Fields |
|---|---|
| Identity/tenant | `clinicId`, `bookedByUid`, `staffUids` |
| Date/queue | `operatingDate`, `queueNumber`, `queueLabel`, `bookingRef` |
| Doctor | `doctorId`, `doctorUid`, `doctorName`, `doctorSpecialization` |
| Patient | `patientName`, `mobileNumber`, `villageOrTown`, `mobileOwnership` |
| Booking | `bookingSource` (`ONLINE` / `WALK_IN`) |
| Queue state | `queueStatus` (`WAITING`, `IN_CONSULTATION`, `COMPLETED`, `ABSENT`, `CANCELLED`), `arrived`, `emergencyPriority`, `absentReturnPriority` |
| Payment | `paymentStatus`, `paymentMethod`, `advanceAmountInr`, `paidAmountInr`, `refundedAmountInr`, `paymentReference`, `paymentUpdatedByUid`, `paymentUpdatedAt` |
| Override | `overrideUsed`, `overrideType`, `overrideReason`, `overrideByUid` |
| Idempotency | `idempotencyKey` |
| Alert state | `lastVoiceAlertAt`, `voiceAlertPosition`, `voiceAlertEventId` |
| Lifecycle timestamps | `calledAt`, `startedAt`, `completedAt`, `cancelledAt`, `createdAt`, `updatedAt` |

Payment status enum in the model: `PENDING`, `INITIATED`, `VERIFIED`, `NOT_RECEIVED`, `REFUNDED`, `REVERSED`. Payment method: `NONE`, `UPI`, `CASH`.

### 5.5 Important security boundaries

- Firestore Rules default to deny.
- A valid licence claim must be present, belong to the expected Firebase project, and not be expired.
- Clinic owner/staff/doctor/receptionist membership is checked using UID fields on the clinic root and doctor/receptionist documents.
- Appointment writes are constrained by queue counter and idempotency documents using `getAfter/existsAfter` checks.
- Appointment and audit history are not meant to be deleted by ordinary clients.
- `DR001` cannot be deleted under the doctor rule; use soft removal for other doctor records to retain historical references.
- The Cloudflare Worker uses a server service identity to call Firestore REST. Its service-account key must remain a Worker secret.
- Never loosen the default-deny rules for convenience.

---

## 6. Identity, email accounts and ownership map

This is what the repository proves today:

| System | Verified identifier in source | What it means | Email status |
|---|---|---|---|
| GitHub repository owner | `billionscapital369-work` | GitHub account/owner namespace for the repository | Account email not proven by source |
| Clinic Firebase project | `gen-lang-client-0473210133` | Owns clinic Auth, Firestore, Functions and PWA Hosting | Google project owner/billing email must be checked in Cloud Console |
| Clinic bootstrap admin | `ezygames1234@gmail.com` | Verified-email bootstrap admin condition in clinic Firestore Rules | Email is explicitly confirmed in code |
| Clinic API Cloudflare account | `d46f7a3a2dd6ab99aab4feaa64c8b8a4` | Account that owns/deploys clinic API Worker per deployment config | Account display label previously shown as Ezygames1234@gmail.com's Account; confirm actual login email in Cloudflare dashboard |
| Master Firebase project | `svanam-clinicqueue-control` | Owns master dashboard Auth/Firestore/Hosting | Owner/billing email not visible in repository |
| Master dashboard admin | UID `1ucCKq9OgoY9Ue0g7m9rcnf4E1W2` | Only UID accepted by dashboard build configuration | **VERIFY email** in Firebase Authentication for master project |
| Clinic Functions deploy identity | GitHub secret `FIREBASE_SERVICE_ACCOUNT` | Service-account JSON used by GitHub Actions to deploy clinic Functions/Hosting | Client email hidden in secret; inspect service account metadata in Google Cloud IAM |
| Master dashboard deploy identity | GitHub secret `MASTER_FIREBASE_SERVICE_ACCOUNT` | Service-account JSON used to deploy master dashboard | Client email hidden in secret; inspect service account metadata in master Google Cloud IAM |
| Clinic API runtime identity | Cloudflare secret `FIREBASE_SERVICE_ACCOUNT_JSON` | Service-account JSON used by Worker to access clinic Firestore and mint custom tokens | Client email hidden in Worker secret; inspect service-account metadata in clinic Google Cloud IAM |
| Cloudflare deploy identity | GitHub secret `CLOUDFLARE_API_TOKEN` | Authorises Worker deployment | Token owner/creator email must be checked in Cloudflare profile/audit log |

**Do not conflate these identities.** A Google sign-in user, a Firebase project owner, a service account, a GitHub account and a Cloudflare API token are different principals. The secret names identify which credential is consumed; they do not reveal the email inside the credential.

### Account ownership verification checklist

In the relevant consoles, record the account email and role (never record credential values):
1. Google Cloud Console → clinic project → IAM: project owners/editors and service-account principals.
2. Firebase Console → clinic project → Authentication → Users: confirm the bootstrap admin and actual clinic owner accounts.
3. Google Cloud Console → master project → IAM and Firebase Authentication: map master admin UID to its email and check project owners.
4. GitHub → repository Settings → Secrets and variables → Actions: confirm secret names exist and are available to the correct environment. Secret values cannot be read back.
5. Cloudflare → account profile / Workers & Pages / API Tokens: confirm account login, Worker ownership, token scope and service bindings.
6. Master Licence Worker: locate its Cloudflare account, deployment source and runtime credentials separately.

---

## 7. CI/CD and deployment map

| Workflow | Trigger | Target | Credential |
|---|---|---|---|
| `.github/workflows/clinicqueue-ci.yml` | Licensed branch push | Android compile/tests, Firestore rules tests, API tests, PWA build | No production deploy credential |
| `.github/workflows/clinicqueue-licensed-release.yml` | Licensed branch push/path or manual (see workflow) | Signed Android release APK | Production signing secrets |
| `.github/workflows/firebase-hosting-deploy.yml` | Push to `clinicqueue-licensed` affecting `patient-pwa/**`, or manual | Clinic patient PWA Hosting in `gen-lang-client-0473210133` | `FIREBASE_SERVICE_ACCOUNT` + PWA build vars |
| `.github/workflows/cloudflare-clinic-api-deploy.yml` | Push to `clinicqueue-licensed` affecting `clinic-api/**`, or manual | Clinic API Worker | `CLOUDFLARE_API_TOKEN` |
| `.github/workflows/firebase-functions-deploy.yml` | Manual, or push to `firebase-complete-system` | Clinic Firebase Functions | `FIREBASE_SERVICE_ACCOUNT`, GitHub environment `firebase-production` |
| `.github/workflows/firebase-licensed-rules-deploy.yml` | See workflow file | Clinic Firestore Rules | Firebase deploy identity |
| `.github/workflows/master-dashboard-ci.yml` | Master-dashboard source push/PR | Master dashboard build/typecheck | None |
| `.github/workflows/master-dashboard-deploy.yml` | Manual dispatch only | Master dashboard Hosting site | `MASTER_FIREBASE_SERVICE_ACCOUNT`, master Firebase build vars |

**Deployment warning:** the Functions deployment workflow is configured for manual dispatch or pushes to `firebase-complete-system`, not ordinary pushes to `clinicqueue-licensed`. Do not assume a change to `functions/**` on the Licensed branch automatically deploys Functions. Check the exact GitHub Actions run and live function deployment before release.

The patient PWA Hosting deployment for commit `cbc22b266398501cd65bc2ad008b16b0ef40f9f6` completed successfully (workflow run `50012459083`). The matching CI run `50012459039` had PWA build and Firestore/API tests passing at the time of this audit; Android compilation was still running when last checked. This is a point-in-time status, not a final release sign-off.

---

## 8. Cache and Firestore read strategy

- Clinic API doctor directory response: 12-second edge cache (directory data only).
- Clinic API doctor/date availability response: 5-second cache.
- Authentication and licence checks continue to run; these cache windows do not bypass licence enforcement.
- Booking always revalidates live Firestore state transactionally.
- Do not edge-cache private patient appointments, names, mobile numbers or individual queue status.
- PWA real-time Firestore listeners are used for live availability/appointment state. Repeated user refreshes can still produce Firestore reads; cache only reduces eligible API-backed reads.
- Android direct Firestore reads/listeners are not automatically reduced by Cloudflare Worker cache.

---

## 9. Production readiness and items to verify before final APK/PWA release

### Critical account/security checks
- [ ] Confirm master dashboard UID `1ucCKq9OgoY9Ue0g7m9rcnf4E1W2` maps to the intended master administrator email.
- [ ] Inspect deployed Firestore Rules in master project `svanam-clinicqueue-control`; confirm no public or clinic-user write access to `licenses`.
- [ ] Identify and audit the separate Master Licence Worker source and its deployment account.
- [ ] Confirm the clinic Worker secret `FIREBASE_SERVICE_ACCOUNT_JSON` is a least-privilege service account from the clinic project.
- [ ] Confirm GitHub service-account secrets belong to the intended respective Firebase projects.
- [ ] Confirm Cloudflare API token is restricted to the intended account/Worker deployment scope.
- [ ] Review whether the optional `whatsappApiKey` clinic field is actually used; move integration secrets out of ordinary clinic documents if so.
- [ ] Verify Firebase App Check policy and abuse controls. Current callable functions in source specify `enforceAppCheck: false`; this should be an explicit risk decision before broad production use.

### Functional/schema checks
- [ ] Confirm deployed Functions match the source in `clinicqueue-licensed`.
- [ ] Confirm Firestore database ID and region match the intended production database.
- [ ] Confirm only the primary clinic document is active for this installation.
- [ ] Confirm doctor directory uses `DR001` for the primary doctor and `DR002+` for added doctors; removed doctors remain historical and hidden from active directory.
- [ ] Verify doctor-specific availability and clinic-wide availability precedence for dates.
- [ ] Verify online and walk-in queue allocation, duplicate submission protection, payment transitions and reassignment.
- [ ] Verify daily activity uses India operating date and retains historical records without showing previous-day records as current activity.
- [ ] Verify Admin, Doctor, Receptionist and Patient permissions with separate test accounts.

### Visual/device acceptance
- [ ] Android APK installed on a real Android device; test each role and critical flows.
- [ ] PWA desktop at common laptop/desktop widths.
- [ ] PWA mobile at narrow Android viewport and actual mobile browser.
- [ ] PWA startup/retry, sign-in persistence, offline/poor network and recovery.
- [ ] Booking and live queue refresh across two devices.
- [ ] Accessibility, language rendering and horizontal button/text layout.

### Release sign-off rule
A green source build does not prove cloud deployment, correct production credentials, correct master licence policy, or device-level usability. Release only after the checks above have evidence and the exact APK artifact/version has been identified.

---

## 10. Source files used for this audit

- `firebase.json`, `.firebaserc`, `firestore.rules`
- `functions/index.js`, `functions/license-core.js`
- `clinic-api/wrangler.toml`, `clinic-api/src/index.js`, `clinic-api/src/auth-core.js`, `clinic-api/src/license-core.js`, `clinic-api/src/firestore-rest.js`
- `master-dashboard/src/App.tsx`, `master-dashboard/src/licenseAdmin.ts`, `master-dashboard/firebase.json`
- `patient-pwa/src/App.tsx`, `patient-pwa/src/license.ts`
- `app/build.gradle.kts`, `app/src/main/java/com/example/data/ClinicRepository.kt`, `app/src/main/java/com/example/domain/ClinicModels.kt`, `app/src/main/java/com/example/domain/LicenseSessionEvaluator.kt`
- `.github/workflows/*.yml`

This document is an architecture/schema map derived from source configuration. It is not a penetration test, cloud-console export, or certification of deployed security settings.
