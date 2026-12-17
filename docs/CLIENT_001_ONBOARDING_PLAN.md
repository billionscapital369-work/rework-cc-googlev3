# First External Clinic Onboarding — Client 001

Status: Client Firebase project created; Firestore database creation/configuration not yet confirmed; no production service deployed; no licence activated.
Working branch: `clinicqueue-licensed`
Date recorded: 14 December 2026

## Approved onboarding decisions

- Client contact / clinic administrator email: `billionscapital.bc@gmail.com` (this supersedes the previously supplied email address).

- Firebase project ownership: client owns and creates the project under `billionscapital.bc@gmail.com`.
- Client is the Firebase project owner and controls its billing and IAM. ClinicQueue receives only the access required to configure, support, and maintain the Licensed integration.
- Licence: Master Licence Controller remains authoritative.
- Licence type/status: `TRIAL` / `ACTIVE` only when activation is approved and setup is ready.
- Trial duration: six calendar months, calculated centrally from the actual handover/activation timestamp.
- Trial start: `when_ready`; do not start the clock during setup.
- Production deployments and production data/rules changes: require separate explicit approval.
- Do not store client email addresses, credentials, API secrets, service-account JSON, signing keys, or private keys in this repository.

## Confirmed client account and Firebase project

- Client Google account / contact email: `billionscapital.bc@gmail.com`.
- Firebase project name: `Client 001`.
- Firebase project ID: `client-001-8e041`.
- Firebase project number: `541694165906`.
- Billing plan shown: Spark (no-cost).
- Firebase project is created and visible in the client's console.
- Firestore creation wizard has reached the optional scheduled-backups step. Final database creation and selected location are not yet confirmed; verify them from the next console screen before recording the database as provisioned.
- The earlier proposed email `new-billionscapital.bc@gmail.com` is superseded and must not be used.
- Use the Firebase project ID as the clinic identity and Master Licence lookup key; use the email only as client account/contact metadata.

## Current architecture findings (verified from this branch)

The existing Licensed clinic is configured for one Firebase project. A second clinic cannot safely be onboarded by changing only the APK email or Firebase file.

1. `clinic-api/wrangler.toml` currently identifies the existing clinic project, Firestore database, and PWA origin.
2. `clinic-api/src/auth-core.js` currently hardcodes the existing Firebase project ID and derives the Firebase token issuer from it.
3. `clinic-api/src/index.js` authenticates Firebase tokens using those project-scoped constants, calls Master Licence Control with `CLINIC_PROJECT_ID`, and uses the configured Firestore database.
4. `app/google-services.json` is registered to the existing Android Firebase app. The Android Gradle application ID is currently `com.aistudio.clinicqueue.mvrkpx`.
5. `app/src/main/res/values/firebase_applet_config.xml` currently names the existing Firestore database.
6. `patient-pwa/src/App.tsx` reads Firebase and Clinic API configuration from Vite environment variables.
7. `patient-pwa/.env.production` contains the existing clinic's public Firebase app configuration and current Clinic API URL. The Firebase Hosting workflow also currently supplies the existing database/project identifiers and deploys to the existing Hosting project.
8. `clinic-api/test/auth-core.test.js` currently asserts the existing project ID and issuer. These tests must be made project-configurable before a second clinic can be safely supported.

## Required implementation approach

Use an isolated per-clinic environment for Client 001 while keeping the existing clinic untouched. Keep the same Master Licence Controller as the central licence authority.

### A. New Firebase environment (client-owned)

- Client creates a new Firebase project while signed in as `billionscapital.bc@gmail.com`.
- Register a new Android app and a new Web app in that project.
- Create/identify its Firestore database and choose the database ID explicitly.
- Enable only the required Authentication providers and configure authorised domains.
- Configure required Firestore rules and indexes for this clinic; validate them in an emulator before any production rules deployment.
- Configure Firebase Hosting for the new patient PWA.
- Client retains project-owner access. Client grants our designated Google account the minimum required Firebase project roles for setup and support; confirm the exact account and roles before access is granted.
- Do not copy existing clinic patient or appointment data into the new project.

### B. Clinic API configuration and client-owned Cloudflare

- Make Firebase project identity a validated runtime configuration rather than a source-code constant.
- Derive JWT issuer and audience checks from the configured clinic project ID.
- Ensure custom-token claims are scoped to the configured clinic project.
- Keep Firestore project/database selection and CORS origin aligned with the new clinic environment.
- Keep Master Licence Controller URL shared; its lookup key must be the new Firebase project ID, not the client's email.
- Client creates/owns the Cloudflare account under `billionscapital.bc@gmail.com` and grants our designated Cloudflare user the required scoped access to deploy/manage the Client 001 Worker.
- Deploy a separate Worker for Client 001 in the client's Cloudflare account, with its own Firebase service-account secret stored as a Cloudflare secret. Never commit the secret. Do not overwrite the existing clinic Worker configuration or secret.
- Configure the client Worker to call our existing Master Licence Controller URL; only the Master Controller remains in our Cloudflare account.
- Preserve the existing 30-second licence cache unless tests demonstrate a reason to change it; licence status/expiry must remain dynamic and Master-controlled.
- Add tests proving that tokens from another clinic project are rejected and that each clinic Worker can only access its configured Firestore project.

### C. Android APK

- Register the new Android package in the new Firebase project and obtain its matching `google-services.json`.
- Decide a distinct application ID before release if the new client's app must coexist on a device with the existing clinic app. A shared application ID would make Android treat it as the same installed app and can replace/update the existing installation.
- Confirm Google Sign-In OAuth client configuration and signing-certificate fingerprints for the new Firebase registration.
- Keep licence enforcement enabled. Never distribute the preview APK labelled `Not-Enforced`.
- Do not change or replace the existing clinic's signing key as part of this onboarding.
- Build a signed client-specific APK only after its Firebase registration and API configuration are verified.

### D. Patient PWA

- Build with the new project's Web app config, new Clinic API URL, and new Firestore database ID.
- Deploy to the new client's Firebase Hosting site only after separate approval.
- Do not change the existing project's Hosting configuration or published PWA.
- Verify the uploaded clinic QR image, clinic details, availability, booking, and appointment status against Client 001's isolated data.

### E. Master Licence Controller

- First verify the Master Worker POST contract with a safe test/read-only verification path; do not create or activate a licence record during preparation.
- Once the new Firebase project ID exists, create a Master Licence record keyed by that project ID, with the client's email as the contact/admin email.
- Set `TRIAL`, `ACTIVE`, and the agreed activation timestamp only at handover.
- Calculate expiry as six calendar months from the actual activation date/time using the Master Controller's supported timestamp format and agreed timezone.
- Confirm that the Master API returns `valid`, `status`, `licenseType`, and the dynamic `expiresAt`.
- Do not put trial duration, start date, or expiry date into APK/PWA/Worker source code.

## Release gates

No production action is authorised by this preparation record. Obtain explicit approval before each relevant production action, including:
- creating or changing Firebase or Cloudflare resources in the client's accounts;
- deploying a new Clinic API Worker;
- deploying Firestore rules or indexes;
- deploying Patient PWA Hosting;
- creating/activating the Master licence record;
- distributing the signed APK as the client's live app.

## Verification checklist before handover

- [ ] New Firebase project ID and database ID recorded (non-secret identifiers).
- [ ] Client retains Firebase and Cloudflare ownership; our support access is scoped and confirmed.
- [ ] New Android and Web Firebase apps registered.
- [ ] New API Worker configuration and service-account secret installed securely.
- [ ] API authentication rejects tokens from other Firebase projects.
- [ ] Master licence check uses the new project ID and returns dynamic expiry.
- [ ] Firestore emulator/rules tests pass for the new clinic configuration.
- [ ] Signed Licensed APK built and signature verified.
- [ ] PWA built against the new environment and deployed only after approval.
- [ ] Data-isolation tests confirm no access to the existing clinic's project/database.
- [ ] Login, clinic setup, queue, QR, online booking, and licence enforcement tested.
- [ ] Six-month trial activated only at ready-for-handover time.
- [ ] Client handover completed and activation timestamp/expiry confirmed in Master Controller.

## Current status

Preparation and source inspection only. No Firebase project has been created, no client-specific source configuration has been committed, no licence record has been created, no APK has been built for Client 001, and no production service has been deployed.


## Latest onboarding correction — 14 December 2026

The confirmed account is `billionscapital.bc@gmail.com`, not `new-billionscapital.bc@gmail.com`. Client 001 Firebase project details are:

- Project name: `Client 001`
- Project ID: `client-001-8e041`
- Project number: `541694165906`
- Billing: Spark (no-cost)

The Firebase project exists. The Firestore wizard has reached the scheduled-backups step, but the user has not yet confirmed the database creation completion screen or final location. Do not assume Firestore is provisioned until verified. Client owns the Firebase/Google Cloud project; the client-specific Cloudflare account is also intended to be client-owned. Master Licence Controller remains under ClinicQueue control.
