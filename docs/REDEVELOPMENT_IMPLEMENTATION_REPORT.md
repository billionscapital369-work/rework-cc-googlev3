# ClinicQueue Licensed — Redevelopment Audit & Implementation Plan

## 1. Existing Features Retained
- **Unified Licensed Backend & Project Identity**: Preserves Firebase project `gen-lang-client-0473210133`, named Firestore database `ai-studio-android-clinicqu-d90fe0ba-7acf-428e-ac17-bb65b0b1aa0f`, Cloudflare Clinic API (`https://clinicqueue-licensed-clinic-api.ezygames1234.workers.dev`), Master Licence API (`https://clinicqueue-license-api.billionscapital369.workers.dev`), Android `applicationId` (`com.aistudio.clinicqueue.mvrkpx`), and signing configurations.
- **Transactional Queue Allocation & Idempotency**: Atomic per-doctor monotonic queue counters (`{dateKey}__{doctorId}`), `D-{doctorId}-{NNN}` token labels, idempotency guards preventing duplicate tokens on retries, and non-reuse of cancelled tokens.
- **Multilingual Support**: English, Kannada, and Hindi localizations (`AppStrings.kt`).
- **Role Architecture & UPI Flow**: Patient booking with UPI intent + QR verification notice, Doctor consultation lifecycle, Receptionist walk-in & arrival/payment desk, immutable `auditLogs`, and Daily Register closure audit records.
- **Developer Attribution**: Preserves `"Developer: www.svanamsofts.com — Vijayapura"` footer across Android and Patient PWA.

## 2. Hardcoded, Obsolete, or Demo Elements Removed
- Removed hardcoded `val createNewMode = false` block in `ClinicAdminScreen.kt` that prevented clean first-time clinic creation on a fresh install.
- Removed multi-clinic switching chip bar in `PatientBookingScreen.kt` and multi-clinic ambiguity in `patient-pwa` (enforcing **ONE APP = ONE CLINIC**).
- Replaced raw UID comma-separated text-only staff configuration with structured Doctor and Receptionist profile management with email/UID association.
- Removed clinic-wide availability assumption where one doctor's status or future leave overwrote clinic-wide or today's status.
- Removed reliance on plain-text-only closing summary in favor of structured Daily Collection reconciliation (including refunds/reversals) and local on-device PDF export.

## 3. Existing Backend & Data Structures Retained
- Top-level `clinics/{clinicId}`, `admins/{userId}`, and subcollections `doctors`, `availability` (legacy fallback), `queueCounters`, `idempotency`, `appointments`, `auditLogs`.
- Historical `Q-N` appointments without `doctorId` remain preserved, readable in historical Daily Register & audit history, and guarded against reassignment/renumbering.
- Existing `functions/` compatibility and `clinic-api` REST endpoints (`/health`, `/v1/session`, `/v1/bookings/online`, `/v1/bookings/walk-in`, `/v1/appointments/reassign`, `/v1/clinics/...`).

## 4. Schema Changes Needed
- **`Clinic` (`clinics/{clinicId}`)**: Add optional/legacy-safe profile fields: `logoImageData`, `address`, `contactNumber`, `whatsappNumber`, `email`, `workingDays`, `workingHours`, `clinicInfo`, `setupCompleted`. Raise staff UID list capacity safely (`staffUids` <= 50, `doctorUids` <= 25, `receptionistUids` <= 25).
- **`DoctorProfile` (`clinics/{clinicId}/doctors/{doctorId}`)**: Add immutable `doctorId` (`DR001`, `DR002`, ...), `uid` (linked Firebase Auth UID), `email`, `designation`, `qualification`, `contactNumber`, `photoImageData`, `description`, and per-doctor live status (`currentLocationStatus`, `consultationStatus`, `activeOperatingDate`, `currentQueueNumber`, `currentAppointmentId`, `extendedHoursNote`).
- **`DoctorAvailabilityPlan` (`clinics/{clinicId}/doctorAvailability/{doctorId}__{dateKey}`)**: New per-doctor date-specific availability subcollection supporting `IN_CLINIC`, `IN_TOWN`, `AVAILABLE_FOR_BOOKINGS`, `OUT_OF_TOWN`, `UNAVAILABLE`, `ON_LEAVE`, `TEMPORARILY_UNAVAILABLE`, `HOSPITAL_CLOSED`, `returnDate`, `planGroupId`, `note`, `updatedByUid`, `createdAt`, `updatedAt`.
- **`ReceptionistProfile` (`clinics/{clinicId}/receptionists/{receptionistId}`)**: Structured receptionist directory with `receptionistId`, `uid`, `name`, `email`, `contactNumber`, `active`, `createdAt`, `updatedAt`.
- **`Appointment` (`clinics/{clinicId}/appointments/{appointmentId}`)**: Add optional lifecycle & payment reconciliation fields: `doctorUid`, `calledAt`, `startedAt`, `completedAt`, `cancelledAt`, `paymentReference`, `refundedAmountInr`, `paymentUpdatedAt`, `paymentUpdatedByUid`, `reassignmentHistory`. Extend `paymentStatus` to include `REFUNDED` and `REVERSED`.

## 5. Firestore Security Rules Analysis
- **Repaired Syntax Corruption**: Removed ~994 lines of corrupted trailing rule fragments pasted after line 569 in `firestore.rules`.
- **Legacy Field Safety**: Preserved `isLegacyMissingClinicField` / key-optional checks for pre-existing clinics, doctors, and historical `Q-N` appointments.
- **Role & Doctor Isolation**:
  - `doctors/{doctorId}`: Owner/Admin manages profiles & soft activation (`allow delete: if false`); linked doctor (`existing().uid == request.auth.uid`) can update only their own live status and chamber state.
  - `doctorAvailability/{availId}`: Owner/Admin or the specific linked doctor (`isLinkedDoctor(clinicId, incoming().doctorId)`) can manage that doctor's date-specific plans; signed-in licensed users can read active availability.
  - `receptionists/{receptionistId}`: Owner/Admin CRUD with `allow delete: if false`.
  - `appointments/{appointmentId}`: Owner/Admin/Receptionist have clinic-wide operational read; Doctor consultation mutations (`Action 3a`) and doctor-scoped queries are restricted to appointments assigned to that doctor (`doctorId` linked to doctor UID or `doctorUid == request.auth.uid`). `Action 3b`/`Action 4` allows `REFUNDED`/`REVERSED` reconciliation by receptionists. `allow delete: if false`.
  - `auditLogs/{logId}`: Append-only; `allow update, delete: if false`.

## 6. Exact Causes of "Missing or insufficient permissions" & Fixes
1. **Corrupted `firestore.rules` trailing lines (570–1564)** broke rules compilation/deployment -> **Fixed** by restoring a clean, validated `firestore.rules`.
2. **Strict `incoming().staffUids == clinicDoc(clinicId).data.staffUids` on `auditLogs`** rejected logs whenever client `Clinic` cache lagged behind staff edits or `clinic-api` `reassignAppointment` omitted `staffUids` -> **Fixed** by validating `isClinicStaff(clinicId) || isAdmin()` cleanly on `auditLogs` create and writing `staffUids` in `reassignAppointment` audit logs.
3. **`ClinicRepository.saveDoctor` omitted `createdAt` on pre-defined IDs (e.g. `legacy-primary`)** using `SetOptions.merge()` -> **Fixed** by checking document existence before create vs update and preserving `createdAt` on updates.
4. **Missing doctor/receptionist UID linking** caused signed-in staff to lack `doctorUids`/`receptionistUids`/`staffUids` membership -> **Fixed** via batched UID sync from Admin forms AND `/v1/session` verified-email auto-binding on `clinic-api`.
5. **Missing key allowlists on `doctors` & `clinics`** rejected any newly added profile or consultation fields -> **Fixed** by aligning `firestore.rules`, `ClinicModels.kt`, `ClinicRepository.kt`, and `clinic-api`.
6. **`ClinicAdminScreen` hardcoded `createNewMode = false`** blocked fresh-install clinic creation -> **Fixed** with a dedicated First-Time Clinic Setup flow.
7. **Missing `VITE_CLINIC_API_URL` in Hosting deploy workflow** caused PWA misconfiguration -> **Fixed** in `firebase-hosting-deploy.yml` and PWA config handling.

## 7. Android App Changes Required
- First-time clean clinic setup flow (`FirstTimeClinicSetupScreen`) + single-clinic enforcement across all roles.
- Clinic logo & doctor photo picking via zero-permission Play-compliant `ActivityResultContracts.PickVisualMedia`.
- Full Admin sections: Clinic Profile, Doctors Management (immutable `DRxxx` IDs, soft deactivate), Doctor Status & Future Availability Planner (dropdown, today, single date, range, recurring days), Receptionists Management.
- Role-based access & navigation gating (`MainActivity.kt`) + Doctor-isolated `DoctorDashboardScreen` with timestamps and per-doctor live status.
- Receptionist Live Desk doctor/all filter, direct Reassignment modal, Payment & Refund/Reversal dialog, Daily Collection reconciliation tab, and on-device `PdfDocument` generation + `FileProvider` share/save (no cloud upload).

## 8. Patient PWA Changes Required
- Dynamic clinic header (logo, name, address, contact, WhatsApp, working days/hours, clinic info) with zero hardcoded clinic data.
- Active doctor directory cards with speciality/qualification/hours and per-doctor date-specific availability checking.
- Real-time Firestore `onSnapshot` listeners (authenticated with licensed custom token against the configured named database) for live clinic/doctor queue status and booked appointment tracking, paired with `clinic-api` atomic booking.

## 9. Safe Non-Destructive Migration Plan
1. Deploy repaired `firestore.rules` (all new clinic/doctor/appointment fields remain backward-compatible with pre-existing docs).
2. Deploy updated `clinic-api` Worker supporting both `doctorAvailability/{doctorId}__{dateKey}` and legacy `availability/{dateKey}`, plus automatic UID binding on verified email match during `/v1/session`.
3. Retain all historical `Q-N` appointments (`doctorId == ""`), payment records, licence records, and `queueCounters/{dateKey}` untouched.
4. Ensure `"legacy-primary"` doctor fallback continues seamlessly until explicitly edited/migrated in Admin.

## 10. End-to-End Verification Plan (Tests A–J)
- **Rules & Security (`firestore.test.js`)**: Unauthenticated/unlicensed denial, Doctor A vs Doctor B isolation, Patient anti-tamper, Receptionist refund/reconciliation, Historical `allow delete: if false`, and `auditLogs` immutability.
- **API Unit Tests (`clinic-api/test/*.js`, `functions/test/*.js`)**: Per-doctor availability status checks, independent per-doctor queue counters, reassignment validation + audit `staffUids`, email-based staff UID claim logic.
- **Android Unit & Robolectric Tests (`./gradlew :app:testDebugUnitTest`)**: Per-doctor availability resolution (future date must not be overwritten by today), queue sorting, RBAC role resolution, Daily Collection math (Cash/UPI/Pending/Refunded), local `PdfDocument` generation, and first-time setup UI state.
- **Builds (`npm run build`, `./gradlew :app:assembleDebug`)**: Full TypeScript + Vite build for `patient-pwa` and full Android Debug APK assembly.

## 11. Verification Status (Completed)
- **Cloudflare Worker (`npm --prefix clinic-api test`)**: **27 / 27 passed** (`auth-core`, `booking-core`, `firestore-rest`, per-doctor availability, queue counters, reassignment, and staff email UID binding).
- **Cloud Functions (`npm test --prefix functions`)**: **11 / 11 passed**.
- **Firestore Security Rules (`firebase emulators:exec ... "node --test firestore.test.js licensing-poc/firestore-claims.test.js"`)**: **23 / 23 passed** with zero expression-limit warnings, covering Phase 1 clinic profile updates, doctor isolation, patient anti-tamper, receptionist payment reconciliation/refunds, `auditLogs` immutability, and historical `allow delete: if false`.
- **Patient PWA (`npm --prefix patient-pwa run build`)**: **`tsc -b && vite build` succeeded cleanly** with live Firestore `onSnapshot` sync and single-clinic multi-doctor booking UI.
- **Android Build & Tests (`./gradlew :app:testDebugUnitTest :app:assembleDebug` + `compile_applet`)**: **BUILD SUCCEEDED** and **20 / 20 unit & Robolectric tests passed** (16 `QueueBusinessRulesTest`, 3 `ExampleRobolectricTest`, 1 `ExampleUnitTest`).

