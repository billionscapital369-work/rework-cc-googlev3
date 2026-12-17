# Disaster Recovery & Rollback Strategy

## 1. Dual-Stack Architectural Safety Principle

Throughout the transition to Cloudflare Free infrastructure, the existing Google Cloud and Firebase production services remain **100% online, unmodified, and fully operational**.
- Firebase Authentication is not deleted or disabled.
- Firestore security rules, subcollections, and indexes remain active.
- Android, Patient PWA, and Web Portal production configurations retain their full Firebase drivers.

---

## 2. Rollback Triggers

A rollback from Cloudflare back to Firebase is executed if any of the following occur during initial cutover:
1. Cloudflare Workers or D1 API error rates exceed 0.5% over a 15-minute window.
2. Durable Object queue counter desynchronization or SQLite corruption occurs.
3. Master Licence verification fails continuously due to edge network disruptions.
4. Reception staff report unrecoverable operational blockers on the native Android UI.

---

## 3. Rollback Execution Procedure

### Step 1: Client Endpoint Redirection
Switch client application configuration back to Firebase:
- **Web Portal**: Set `VITE_BACKEND_PROVIDER=FIREBASE` in deployment environment.
- **Patient PWA**: Re-deploy Cloudflare Pages pointing to Firebase backend endpoints.
- **Android App**: Roll back client config to Firebase Repository (which remains bundled in the APK).

### Step 2: Durable Object Outbox Drain
Ensure all in-flight queue operations recorded in Durable Objects are flushed to D1:
```bash
# Invoke outbox drain endpoint
curl -X POST https://<worker-domain>/v1/internal/flush-outbox \
  -H "Authorization: Bearer <ADMIN_SECRET>"
```
Verify that `getPendingOutboxCount() === 0`.

### Step 3: Delta Export from D1 to Firestore
If appointments were created during the Cloudflare trial window:
1. Run delta query on D1:
   ```sql
   SELECT * FROM appointments WHERE created_at > '<cutover_timestamp>';
   ```
2. Re-import delta appointments into Firestore `/clinics/{clinicId}/appointments/{id}`.

### Step 4: Verification of Patient Continuity
Verify on Firestore console that:
- Daily issued counters match the last allocated queue numbers.
- Active operating dates match across all doctor subcollections.
- Staff can resume booking via Firebase with zero data loss.
