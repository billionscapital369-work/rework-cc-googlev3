import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = path.resolve(__dirname, "../../migrations");

/**
 * Real SQLite adapter mimicking Cloudflare D1 (`prepare/bind/first/all/run/batch`).
 * Backed by Node 22 built-in `node:sqlite` (`DatabaseSync`).
 */
export class D1SqliteAdapter {
  constructor(dbPath = ":memory:") {
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.failNextBatchError = null;
  }

  injectNextFailure(errorMessage = "SIMULATED_D1_OUTAGE") {
    this.failNextBatchError = errorMessage;
  }

  exec(sql) {
    return this.db.exec(sql);
  }

  prepare(sql) {
    const self = this;
    const stmt = this.db.prepare(sql);
    const bound = {
      params: [],
      bind(...args) {
        bound.params = args;
        return bound;
      },
      async first() {
        return stmt.get(...bound.params) || null;
      },
      async all() {
        const results = stmt.all(...bound.params);
        return { success: true, results, meta: { changes: 0 } };
      },
      async run() {
        if (self.failNextBatchError) {
          const msg = self.failNextBatchError;
          self.failNextBatchError = null;
          throw new Error(msg);
        }
        const info = stmt.run(...bound.params);
        return {
          success: true,
          meta: {
            changes: Number(info.changes || 0),
            last_row_id: Number(info.lastInsertRowid || 0)
          }
        };
      }
    };
    return bound;
  }

  async batch(statements) {
    const results = [];
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      for (const s of statements) {
        results.push(await s.run());
      }
      this.db.exec("COMMIT;");
      return results;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {}
      throw err;
    }
  }

  async withTransaction(fn) {
    if (this.failNextBatchError) {
      const msg = this.failNextBatchError;
      this.failNextBatchError = null;
      throw new Error(msg);
    }
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const res = await fn();
      this.db.exec("COMMIT;");
      return res;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {}
      throw err;
    }
  }
}

export function applyMigrationsToD1(d1) {
  const m1 = readFileSync(path.join(MIGRATIONS_DIR, "0001_initial_schema.sql"), "utf8");
  const m2 = readFileSync(path.join(MIGRATIONS_DIR, "0002_indexes_and_outbox.sql"), "utf8");
  const m3 = readFileSync(path.join(MIGRATIONS_DIR, "0003_auth_schema.sql"), "utf8");
  const m4 = readFileSync(path.join(MIGRATIONS_DIR, "0004_security_hardening.sql"), "utf8");
  d1.exec(m1);
  d1.exec(m2);
  d1.exec(m3);
  d1.exec(m4);
  return {
    applied: [
      "0001_initial_schema.sql",
      "0002_indexes_and_outbox.sql",
      "0003_auth_schema.sql",
      "0004_security_hardening.sql"
    ]
  };
}

/**
 * Real SQLite Durable Object context harness mimicking:
 * - `ctx.storage.sql` (`exec().one()`, `exec().toArray()`)
 * - `ctx.storage.transactionSync(fn)` with true SQLite SAVEPOINT / BEGIN IMMEDIATE rollback
 * - `ctx.storage.setAlarm(ts)`
 * - Hibernated WebSocket management (`acceptWebSocket`, `getWebSockets`, attachments)
 */
export function createDoCtxHarness() {
  const doDb = new DatabaseSync(":memory:");
  doDb.exec("PRAGMA foreign_keys = ON;");
  const sockets = new Set();
  const alarms = [];
  let inTx = false;

  const sql = {
    exec(query, ...params) {
      if (params.length === 0) {
        // Might be DDL or parameterless SELECT
        const trimmed = query.trim().toUpperCase();
        if (trimmed.startsWith("SELECT") || trimmed.startsWith("PRAGMA") || trimmed.startsWith("EXPLAIN")) {
          const rows = doDb.prepare(query).all();
          return {
            one: () => rows[0] || null,
            toArray: () => rows
          };
        }
        doDb.exec(query);
        return { one: () => null, toArray: () => [] };
      }
      const stmt = doDb.prepare(query);
      const trimmed = query.trim().toUpperCase();
      if (trimmed.startsWith("SELECT")) {
        const rows = stmt.all(...params);
        return {
          one: () => rows[0] || null,
          toArray: () => rows
        };
      }
      const info = stmt.run(...params);
      return {
        one: () => null,
        toArray: () => [],
        changes: Number(info.changes || 0),
        lastInsertRowid: Number(info.lastInsertRowid || 0)
      };
    }
  };

  return {
    doDb,
    alarms,
    sockets,
    ctx: {
      storage: {
        sql,
        transactionSync(fn) {
          if (inTx) return fn();
          inTx = true;
          doDb.exec("BEGIN IMMEDIATE;");
          try {
            const res = fn();
            doDb.exec("COMMIT;");
            return res;
          } catch (err) {
            try {
              doDb.exec("ROLLBACK;");
            } catch {}
            throw err;
          } finally {
            inTx = false;
          }
        },
        async setAlarm(ts) {
          alarms.push(ts);
        }
      },
      acceptWebSocket(ws) {
        sockets.add(ws);
      },
      getWebSockets() {
        return Array.from(sockets).filter((s) => !s.closed);
      }
    }
  };
}

export function createMockWebSocket({ failOnSend = false } = {}) {
  const sent = [];
  let attachment = null;
  return {
    sent,
    closed: false,
    closeCode: null,
    closeReason: null,
    serializeAttachment(data) {
      attachment = structuredClone(data);
    },
    deserializeAttachment() {
      return attachment ? structuredClone(attachment) : null;
    },
    send(msg) {
      if (failOnSend || this.closed) {
        throw new Error("WS_BROKEN_PIPE");
      }
      sent.push(JSON.parse(msg));
    },
    close(code = 1000, reason = "") {
      this.closed = true;
      this.closeCode = code;
      this.closeReason = reason;
    }
  };
}

export async function seedClinicInD1(d1, {
  clinicId = "clinic-alpha",
  ownerUid = "owner-1",
  receptionistUid = "recep-1",
  dailyCapacity = 40,
  sundayClosed = 1,
  minAdvanceInr = 100,
  doctors = [
    { doctorId: "dr-sharma", uid: "doc-u1", name: "Dr. A. Sharma", specialization: "General Medicine", workingDays: [1, 2, 3, 4, 5, 6] },
    { doctorId: "dr-patel", uid: "doc-u2", name: "Dr. R. Patel", specialization: "Pediatrics", workingDays: [1, 2, 3, 4, 5, 6] }
  ]
} = {}) {
  const now = "2026-12-17T06:00:00.000Z";
  await d1
    .prepare(
      `INSERT INTO clinics (
        id, owner_uid, active, clinic_name, town_or_city, doctor_name, doctor_specialization,
        upi_id, upi_payee_name, min_advance_inr, daily_capacity, sunday_closed, created_at, updated_at
      ) VALUES (?, ?, 1, 'Alpha Care Clinic', 'Dharwad', ?, ?, 'alpha@upi', 'Alpha Care', ?, ?, ?, ?, ?)`
    )
    .bind(
      clinicId,
      ownerUid,
      doctors[0]?.name || "Dr. Primary",
      doctors[0]?.specialization || "General",
      minAdvanceInr,
      dailyCapacity,
      sundayClosed,
      now,
      now
    )
    .run();

  await d1
    .prepare(
      `INSERT INTO clinic_memberships (clinic_id, uid, is_owner, is_staff, is_doctor, is_receptionist, active, created_at, updated_at)
       VALUES (?, ?, 1, 1, 0, 0, 1, ?, ?), (?, ?, 0, 1, 0, 1, 1, ?, ?)`
    )
    .bind(clinicId, ownerUid, now, now, clinicId, receptionistUid, now, now)
    .run();

  for (const doc of doctors) {
    await d1
      .prepare(
        `INSERT INTO doctors (
          clinic_id, id, doctor_id, uid, name, specialization, active, working_days_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
      )
      .bind(
        clinicId,
        doc.doctorId,
        doc.doctorId,
        doc.uid || "",
        doc.name,
        doc.specialization,
        JSON.stringify(doc.workingDays || [1, 2, 3, 4, 5, 6]),
        now,
        now
      )
      .run();
  }
}
