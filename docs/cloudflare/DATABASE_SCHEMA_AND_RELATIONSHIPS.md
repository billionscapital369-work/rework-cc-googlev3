# Cloudflare D1 Database Schema & Relationships

The ClinicQueue relational schema is implemented across three migration scripts:
1. `0001_initial_schema.sql`: Core multi-tenant clinic, staff, and appointment tables.
2. `0002_indexes_and_outbox.sql`: Composite performance indexes and outbox deduplication ledger.
3. `0003_auth_schema.sql`: First-party authentication, token management, and account claim tables.

---

## 1. Relational Entity Overview

```
+--------------------+           +-----------------------+
|      clinics       | <-------+ |  clinic_memberships   |
| (Multi-tenant Root)|           +-----------------------+
+---------+----------+                       |
          |                                  v
          +--------------------------> +-----------+
          |                            |   users   |
          v                            +-----------+
+--------------------+                       |
|      doctors       |                       v
+---------+----------+                 +------------+
          |                            | auth_users |
          v                            +------------+
+--------------------+                       |
|    appointments    |                       +---> refresh_tokens
+---------+----------+                       +---> password_resets
          |                                  +---> account_claims
          +---> appointment_reassignments
          +---> audit_logs
```

---

## 2. Table Catalog & Constraint Enforcements

### 2.1 Core Multi-Tenant Tables
- **`clinics`**: Root organization entity.
  - PK: `id TEXT`
  - CHECK constraints: `active IN (0, 1)`, `theme_id IN ('teal', 'chocolate-citrus', 'modern-vibrant', 'gold-navy')`, `min_advance_inr BETWEEN 0 AND 50000`, `daily_capacity BETWEEN 1 AND 500`, `sunday_closed IN (0, 1)`.
- **`clinic_media`**: Normalized binary/base64 media assets (logos, UPI QR codes, doctor photos).
  - FK: `clinic_id REFERENCES clinics(id) ON DELETE RESTRICT`
  - Unique: `(clinic_id, entity_type, entity_id)`
- **`clinic_memberships`**: RBAC user bindings per clinic.
  - Composite PK: `(clinic_id, uid)`
  - Boolean roles: `is_owner`, `is_staff`, `is_doctor`, `is_receptionist`.
- **`doctors`**: Multi-doctor directory.
  - PK: `(clinic_id, id)`
  - Unique: `(clinic_id, doctor_id)`
  - Columns: `working_days_json`, `current_location_status`, `consultation_status`.
- **`receptionists`**: Clinic receptionists.
  - PK: `(clinic_id, id)`
  - Unique: `(clinic_id, receptionist_id)`

### 2.2 Availability & Scheduling
- **`clinic_availability`**: Daily clinic-wide availability overrides.
  - PK: `(clinic_id, date_key)`
- **`doctor_availability`**: Doctor-specific operating date availability.
  - PK: `(clinic_id, id)`
  - Unique: `(clinic_id, doctor_id, date_key)`

### 2.3 Queue & Appointments
- **`queue_counters`**: Sequential ticket counters per doctor and operating date.
  - PK: `(clinic_id, counter_id)`
- **`booking_idempotency`**: Cryptographic idempotency keys for zero double-booking.
  - PK: `(clinic_id, idempotency_key)`
- **`appointments`**: Master patient appointments.
  - PK: `(clinic_id, id)`
  - Unique: `(clinic_id, operating_date, doctor_id, queue_number)` (Strict duplicate ticket prevention)
  - CHECK constraints: `queue_status IN ('WAITING', 'IN_CONSULTATION', 'COMPLETED', 'ABSENT', 'CANCELLED')`, `payment_status IN ('PENDING', 'INITIATED', 'VERIFIED', 'NOT_RECEIVED', 'REFUNDED', 'REVERSED')`, `payment_method IN ('NONE', 'UPI', 'CASH')`.
- **`appointment_reassignments`**: Full audit trail of doctor/date reassignments.
- **`audit_logs`**: Immutable operational actions ledger.
- **`daily_register_closures`**: Reconciled end-of-day register closures with verified cash/UPI totals.

### 2.4 Asynchronous Durable Object Outbox
- **`delivered_outbox_events`**:
  - Primary Key: `(clinic_id, op_id)`
  - Ensures exactly-once application of outbox batches from Durable Objects to D1.

### 2.5 First-Party Authentication
- **`auth_users`**:
  - Primary Key: `uid`
  - Columns: `email UNIQUE`, `password_hash`, `salt`, `iterations`, `role`, `status`.
- **`refresh_tokens`**:
  - Primary Key: `token_id`
  - Columns: `uid`, `token_hash`, `family_id`, `revoked`, `expires_at`.
- **`password_resets`**:
  - Primary Key: `reset_id`
  - Columns: `uid`, `token_hash`, `used`, `expires_at`.
- **`login_throttling`**:
  - Primary Key: `identifier` (IP or email)
  - Columns: `failed_attempts`, `lockout_until`.
- **`account_claims`**:
  - Primary Key: `claim_id`
  - Columns: `claim_token_hash`, `target_uid`, `target_email`, `status`.
