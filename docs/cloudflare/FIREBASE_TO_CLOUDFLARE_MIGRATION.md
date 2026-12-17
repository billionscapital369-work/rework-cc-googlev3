# Firebase to Cloudflare Data Migration Guide

## 1. Migration Strategy & Non-Destructive Principles

The migration of clinic data from Firebase Firestore to Cloudflare D1 is executed with non-destructive, verifiable tooling:
- **No In-Place Modification**: Existing Firestore databases remain online and unaltered.
- **Dry-Run by Default**: The migration tool runs in read-only validation mode unless explicitly invoked with `--execute`.
- **Integrity Checksums**: SHA-256 hashes are computed for each record to verify exact correspondence between Firestore documents and D1 rows.
- **Zero Data Loss Guarantee**: Unmapped fields and schema violations are logged to an audit report prior to database insertion.

---

## 2. Migration Tool (`firestore-to-d1-migrator.js`)

The migration engine is implemented in `cloudflare-prototype/scripts/firestore-to-d1-migrator.js`.

### 2.1 Schema Mapping Matrix

| Firestore Source Path | D1 Destination Table | Transformations & Validations |
| :--- | :--- | :--- |
| `clinics/{clinicId}` | `clinics` | Theme validated to allowed set; numeric limits checked on `minAdvanceInr` & `dailyCapacity`. |
| `clinics/{clinicId}` (`upiQrImageData`, `logoImageData`) | `clinic_media` | Base64 image payloads extracted to dedicated media table to prevent row bloat. |
| `clinics/{clinicId}/doctors/{docId}` | `doctors` | Working days normalized to JSON string; location/consultation statuses validated. |
| `clinics/{clinicId}/doctors/{docId}` (`photoImageData`) | `clinic_media` | Doctor photos normalized into `clinic_media`. |
| `clinics/{clinicId}/appointments/{apptId}` | `appointments` | Date validated against `YYYY-MM-DD`; mobile ownership mapped to `'PATIENT_OWN' \| 'FAMILY_MEMBER'`. |
| `clinics/{clinicId}/queueCounters/{dateKey}` | `queue_counters` | Incremental sequence numbers reconciled against appointment records. |

---

## 3. Step-by-Step Execution Procedure

### Step 1: Export Firestore Dataset
Export the Firestore collections to JSON using Firebase CLI or Google Cloud Console:
```bash
# Export clinic document tree to JSON
gcloud firestore export gs://<staging-bucket>/clinicqueue-export
```

### Step 2: Execute Dry-Run Pre-Validation
Run the migrator in dry-run mode to inspect data integrity:
```bash
node cloudflare-prototype/scripts/firestore-to-d1-migrator.js firestore-export.json
```
Review the generated `Migration Report`:
- Check `report.categories` counts.
- Inspect `report.errors` (if any records failed schema validation).
- Verify that `totalMigratedRecords` is `0` (confirming zero writes in dry-run mode).

### Step 3: Production Import Execution
Apply the validated dataset to Cloudflare D1:
```bash
node cloudflare-prototype/scripts/firestore-to-d1-migrator.js firestore-export.json --execute
```

### Step 4: Checksum Reconciliation
Compare the source record checksums against destination D1 tables:
```sql
SELECT count(*) FROM clinics;
SELECT count(*) FROM doctors;
SELECT count(*) FROM appointments;
```
Ensure row counts and unique constraint checksums match the migration report.
