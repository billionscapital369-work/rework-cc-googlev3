# Remaining Blockers & Pre-Cutover Requirements

## 1. Current Correction & Stabilization Status

All security, API contract, client default-mode, and CI fixes from the consolidated correction pass are implemented:
- Firebase (`CLINIC_API_URL`, Firestore, Firebase Auth) remains the **active production default** across Web Portal, Patient PWA, and Android.
- Cloudflare backend prototype (`cloudflare-prototype/`) passes **35/35** Node SQLite tests (`auth`, OIDC verification, staff invitations, DO WebSocket auth, strict CORS, Master Licence `{ projectId }`, outbox & queue engine).
- Production `clinic-api` (**39/39**) and Firebase `functions` (**14/14**) test suites pass, alongside Web Portal (`npm run lint && npm run build`) and Patient PWA (`npm --prefix patient-pwa run build`).

---

## 2. Container Verification Limits (Run in GitHub CI / Local Workstation)

1. **Android Gradle / Robolectric Build**: Requires JDK 21, Android SDK, and `GOOGLE_SERVICES_JSON_BASE64` (`app/google-services.json`); run `./gradlew --no-daemon :app:assembleDebug :app:testDebugUnitTest` via GitHub Actions CI (`clinicqueue-ci.yml`).
2. **Firebase Firestore Emulator Rules Tests**: Requires Java + `firebase-tools` emulator; run `npx firebase emulators:exec --only firestore --project demo-clinicqueue --config firebase.json "node --test firestore.test.js licensing-poc/firestore-claims.test.js"` in CI or locally.
3. **Git Repository Push**: `.git` metadata is absent in the sandbox workspace; review `git status` and commit/push from a git checkout on `main`.

---

## 3. Pre-Cutover Prerequisites (Deferred Until Separate Approval)

1. Provision free-tier Cloudflare D1 database (`clinicqueue-db`) and apply `migrations/0001` through `0004`.
2. Provision production secrets with Wrangler (`wrangler secret put SESSION_JWT_SECRET`, `wrangler secret put GOOGLE_CLIENT_ID`).
3. Keep `CLINIC_PROJECT_ID = "gen-lang-client-0473210133"` in `wrangler.toml` so Master Licence checks match `clinic-api`.
4. Run `cloudflare-prototype/scripts/firestore-to-d1-migrator.js` (`--dry-run` before `--execute`) only during an approved cutover window.
5. Enable client opt-in environment variables (`VITE_BACKEND_MODE=cloudflare` + HTTPS URLs) only after smoke verification on staging.
