import { FormEvent, Fragment, useEffect, useMemo, useState } from "react";
import { initializeApp, getApps } from "firebase/app";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type User
} from "firebase/auth";
import {
  addDoc,
  arrayUnion,
  collection,
  doc,
  getFirestore,
  onSnapshot,
  serverTimestamp,
  Timestamp,
  updateDoc
} from "firebase/firestore";
import {
  buildHistoryEntry,
  computeDaysRemaining,
  computeNewLicenseDates,
  computeTrialExtensionExpiry,
  hasDuplicateProjectId,
  normalizeProjectId,
  type LicenseHistoryEntry,
  type LicenseStatus,
  type LicenseType
} from "./licenseAdmin";

const env = import.meta.env;
const cfg = {
  apiKey: env.VITE_MASTER_FIREBASE_API_KEY,
  authDomain: env.VITE_MASTER_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_MASTER_FIREBASE_PROJECT_ID,
  appId: env.VITE_MASTER_FIREBASE_APP_ID,
  messagingSenderId: env.VITE_MASTER_FIREBASE_MESSAGING_SENDER_ID
};
const configured =
  Object.values(cfg).every(v => typeof v === "string" && v.length > 5) &&
  Boolean(env.VITE_MASTER_ADMIN_UID);
const app = configured
  ? getApps().find(a => a.name === "clinicqueue-master") ||
    initializeApp(cfg, "clinicqueue-master")
  : null;
const auth = app ? getAuth(app) : null;
const db = app ? getFirestore(app) : null;

interface LicenseRecord {
  id: string;
  clinicName: string;
  clinicEmail: string;
  clinicProjectId: string;
  licenseType: LicenseType;
  status: LicenseStatus;
  startsAt?: Timestamp | null;
  expiresAt?: Timestamp | null;
  pausedAt?: Timestamp | null;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
  history?: LicenseHistoryEntry[];
}

function formatDate(v?: Timestamp | null, emptyText = "Never"): string {
  if (!v) return emptyText;
  return v.toDate().toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
}

function formatDateTimeIso(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function resolveEffectiveStatus(row: LicenseRecord): LicenseStatus {
  if (row.licenseType === "TRIAL" && row.status === "ACTIVE" && row.expiresAt) {
    if (row.expiresAt.toDate().getTime() <= Date.now()) {
      return "EXPIRED";
    }
  }
  return row.status;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [rows, setRows] = useState<LicenseRecord[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [rowBusyId, setRowBusyId] = useState("");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | LicenseStatus>("ALL");

  // Create form fields
  const [clinicName, setClinicName] = useState("");
  const [clinicEmail, setClinicEmail] = useState("");
  const [projectId, setProjectId] = useState("");
  const [licenseType, setLicenseType] = useState<LicenseType>("TRIAL");
  const [durationDays, setDurationDays] = useState("30");
  const [startDate, setStartDate] = useState("");
  const [expiryDate, setExpiryDate] = useState("");

  // Per-row extension / reactivation editor and history drawer
  const [editingRowId, setEditingRowId] = useState("");
  const [extendDaysInput, setExtendDaysInput] = useState("30");
  const [extendDateInput, setExtendDateInput] = useState("");
  const [historyRowId, setHistoryRowId] = useState("");

  useEffect(() => {
    if (!auth) return;
    return onAuthStateChanged(auth, u => {
      setUser(u);
      setAuthReady(true);
    });
  }, []);

  useEffect(() => {
    if (!db || !user || user.uid !== env.VITE_MASTER_ADMIN_UID) {
      setRows([]);
      return;
    }
    return onSnapshot(
      collection(db, "licenses"),
      snap => {
        const list = snap.docs
          .map(d => ({ id: d.id, ...(d.data() as Omit<LicenseRecord, "id">) }))
          .sort(
            (a, b) =>
              (b.createdAt?.toMillis() || b.startsAt?.toMillis() || 0) -
              (a.createdAt?.toMillis() || a.startsAt?.toMillis() || 0)
          );
        setRows(list);
      },
      err => setError(err.message)
    );
  }, [user]);

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(row => {
      const effectiveStatus = resolveEffectiveStatus(row);
      if (statusFilter !== "ALL" && effectiveStatus !== statusFilter) return false;
      if (!q) return true;
      return [row.clinicName, row.clinicEmail, row.clinicProjectId, row.licenseType, effectiveStatus]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [rows, search, statusFilter]);

  async function login(e: FormEvent) {
    e.preventDefault();
    if (!auth) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await signInWithEmailAndPassword(auth, email, password);
      if (result.user.uid !== env.VITE_MASTER_ADMIN_UID) {
        await signOut(auth);
        throw new Error("This account is not authorised as the master administrator.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  }

  async function createLicense(e: FormEvent) {
    e.preventDefault();
    if (!db || !user) return;
    setError("");
    setNotice("");

    const normalizedPid = normalizeProjectId(projectId);
    if (hasDuplicateProjectId(rows, normalizedPid)) {
      setError(`A licence already exists for Firebase Project ID "${normalizedPid}". Manage the existing record below.`);
      return;
    }

    const computed = computeNewLicenseDates({
      clinicName,
      clinicEmail,
      clinicProjectId: normalizedPid,
      licenseType,
      durationDays,
      startDate,
      expiryDate
    });
    if ("error" in computed) {
      setError(computed.error);
      return;
    }

    setBusy(true);
    try {
      const historyEntry = buildHistoryEntry({
        action: "CREATED",
        actorUid: user.uid,
        actorEmail: user.email || "master-admin",
        summary:
          licenseType === "LIFETIME"
            ? `Created LIFETIME licence for project ${normalizedPid}`
            : `Created TRIAL licence expiring on ${computed.expiresAt!.toISOString().slice(0, 10)}`,
        newStatus: "ACTIVE",
        newType: licenseType,
        newExpiresAt: computed.expiresAt
      });

      await addDoc(collection(db, "licenses"), {
        clinicName: clinicName.trim(),
        clinicEmail: clinicEmail.trim().toLowerCase(),
        clinicProjectId: normalizedPid,
        licenseType,
        status: "ACTIVE",
        startsAt: Timestamp.fromDate(computed.startsAt),
        expiresAt: computed.expiresAt ? Timestamp.fromDate(computed.expiresAt) : null,
        pausedAt: null,
        history: [historyEntry],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });

      setClinicName("");
      setClinicEmail("");
      setProjectId("");
      setDurationDays("30");
      setStartDate("");
      setExpiryDate("");
      setNotice(`Registered ${licenseType} licence for ${normalizedPid}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create licence.");
    } finally {
      setBusy(false);
    }
  }

  async function pauseOrResumeOrExpire(row: LicenseRecord, action: "pause" | "resume" | "expire") {
    if (!db || !user) return;
    if (row.licenseType === "LIFETIME") {
      setError("Lifetime licences are not eligible for routine pause or expiry.");
      return;
    }
    setError("");
    setNotice("");
    setRowBusyId(row.id);
    try {
      const ref = doc(db, "licenses", row.id);
      const effectiveStatus = resolveEffectiveStatus(row);
      if (action === "pause") {
        const entry = buildHistoryEntry({
          action: "PAUSED",
          actorUid: user.uid,
          actorEmail: user.email || "master-admin",
          summary: `Paused licence for ${row.clinicName}`,
          previousStatus: effectiveStatus,
          newStatus: "PAUSED",
          previousType: row.licenseType,
          newType: row.licenseType,
          newExpiresAt: row.expiresAt ? row.expiresAt.toDate() : null
        });
        await updateDoc(ref, {
          status: "PAUSED",
          pausedAt: Timestamp.now(),
          history: arrayUnion(entry),
          updatedAt: serverTimestamp()
        });
        setNotice(`Paused licence for ${row.clinicName}.`);
      } else if (action === "resume") {
        const nowMs = Date.now();
        const pausedMs = row.pausedAt?.toDate().getTime() || nowMs;
        const pausedDeltaMs = Math.max(0, nowMs - pausedMs);
        const existingExpiryMs = row.expiresAt?.toDate().getTime() || nowMs;
        const nextExpiry = new Date(existingExpiryMs + pausedDeltaMs);
        const entry = buildHistoryEntry({
          action: "RESUMED",
          actorUid: user.uid,
          actorEmail: user.email || "master-admin",
          summary: `Resumed paused trial (new expiry: ${nextExpiry.toISOString().slice(0, 10)})`,
          previousStatus: effectiveStatus,
          newStatus: "ACTIVE",
          previousType: row.licenseType,
          newType: row.licenseType,
          newExpiresAt: nextExpiry
        });
        await updateDoc(ref, {
          status: "ACTIVE",
          pausedAt: null,
          expiresAt: Timestamp.fromDate(nextExpiry),
          history: arrayUnion(entry),
          updatedAt: serverTimestamp()
        });
        setNotice(`Resumed trial for ${row.clinicName}.`);
      } else {
        const entry = buildHistoryEntry({
          action: "EXPIRED",
          actorUid: user.uid,
          actorEmail: user.email || "master-admin",
          summary: `Marked trial licence EXPIRED`,
          previousStatus: effectiveStatus,
          newStatus: "EXPIRED",
          previousType: row.licenseType,
          newType: row.licenseType,
          newExpiresAt: row.expiresAt ? row.expiresAt.toDate() : null
        });
        await updateDoc(ref, {
          status: "EXPIRED",
          pausedAt: null,
          history: arrayUnion(entry),
          updatedAt: serverTimestamp()
        });
        setNotice(`Marked ${row.clinicName} as EXPIRED.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update licence.");
    } finally {
      setRowBusyId("");
    }
  }

  async function applyTrialExtension(
    row: LicenseRecord,
    opts: { extraDays?: number; explicitDateStr?: string; isReactivation: boolean }
  ) {
    if (!db || !user) return;
    setError("");
    setNotice("");
    const result = computeTrialExtensionExpiry({
      currentExpiryMs: row.expiresAt ? row.expiresAt.toDate().getTime() : null,
      extraDays: opts.extraDays,
      explicitDateStr: opts.explicitDateStr
    });
    if ("error" in result) {
      setError(result.error);
      return;
    }

    setRowBusyId(row.id);
    try {
      const effectiveStatus = resolveEffectiveStatus(row);
      const entry = buildHistoryEntry({
        action: opts.isReactivation ? "REACTIVATED" : "EXTENDED",
        actorUid: user.uid,
        actorEmail: user.email || "master-admin",
        summary: `${opts.isReactivation ? "Reactivated expired trial" : "Extended trial"} to ${result.expiresAt.toISOString().slice(0, 10)}`,
        previousStatus: effectiveStatus,
        newStatus: "ACTIVE",
        previousType: row.licenseType,
        newType: "TRIAL",
        newExpiresAt: result.expiresAt
      });
      await updateDoc(doc(db, "licenses", row.id), {
        licenseType: "TRIAL",
        status: "ACTIVE",
        pausedAt: null,
        expiresAt: Timestamp.fromDate(result.expiresAt),
        history: arrayUnion(entry),
        updatedAt: serverTimestamp()
      });
      setEditingRowId("");
      setExtendDateInput("");
      setNotice(
        `${opts.isReactivation ? "Reactivated" : "Extended"} trial for ${row.clinicName} until ${result.expiresAt.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not extend trial.");
    } finally {
      setRowBusyId("");
    }
  }

  async function upgradeToLifetime(row: LicenseRecord) {
    if (!db || !user) return;
    if (row.licenseType === "LIFETIME") return;
    setError("");
    setNotice("");
    setRowBusyId(row.id);
    try {
      const effectiveStatus = resolveEffectiveStatus(row);
      const entry = buildHistoryEntry({
        action: "UPGRADED_TO_LIFETIME",
        actorUid: user.uid,
        actorEmail: user.email || "master-admin",
        summary: `Upgraded clinic ${row.clinicProjectId} from ${row.licenseType} to LIFETIME`,
        previousStatus: effectiveStatus,
        newStatus: "ACTIVE",
        previousType: row.licenseType,
        newType: "LIFETIME",
        newExpiresAt: null
      });
      await updateDoc(doc(db, "licenses", row.id), {
        licenseType: "LIFETIME",
        status: "ACTIVE",
        pausedAt: null,
        expiresAt: null,
        history: arrayUnion(entry),
        updatedAt: serverTimestamp()
      });
      setEditingRowId("");
      setNotice(`Upgraded ${row.clinicName} to a LIFETIME licence.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not upgrade to Lifetime.");
    } finally {
      setRowBusyId("");
    }
  }

  if (!configured) {
    return (
      <main className="center">
        <section className="panel">
          <h1>Master dashboard setup required</h1>
          <p>
            Copy <code>.env.example</code> to <code>.env</code> and provide the Firebase Web App
            configuration. Do not add service-account keys or private credentials.
          </p>
        </section>
      </main>
    );
  }

  if (!authReady) {
    return <main className="center">Connecting to master authentication…</main>;
  }

  if (!user || user.uid !== env.VITE_MASTER_ADMIN_UID) {
    return (
      <main className="center">
        <form className="panel login" onSubmit={login}>
          <div className="brand">
            CQ<span> / CONTROL</span>
          </div>
          <p className="eyebrow">MASTER ADMINISTRATION</p>
          <h1>Licensing console</h1>
          <p className="muted">Sign in with the authorised master administrator account.</p>
          {error && <p className="error">{error}</p>}
          <label>
            Email
            <input
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              required
              autoComplete="username"
            />
          </label>
          <label>
            Password
            <input
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              required
              autoComplete="current-password"
            />
          </label>
          <button disabled={busy}>{busy ? "Signing in…" : "Sign in securely"}</button>
        </form>
      </main>
    );
  }

  const activeCount = rows.filter(x => resolveEffectiveStatus(x) === "ACTIVE").length;
  const trialCount = rows.filter(x => x.licenseType === "TRIAL").length;
  const lifetimeCount = rows.filter(x => x.licenseType === "LIFETIME").length;

  return (
    <main className="shell">
      <header>
        <div>
          <div className="brand">
            CQ<span> / CONTROL</span>
          </div>
          <p className="eyebrow">MASTER LICENSING · SVANAM-CLINICQUEUE-CONTROL</p>
          <h1>ClinicQueue control centre</h1>
          <p className="muted">
            Manage clinic registrations, trial durations, suspensions, renewals, and lifetime
            upgrades without storing any patient data.
          </p>
        </div>
        <button className="outline" onClick={() => signOut(auth!)}>
          Sign out
        </button>
      </header>

      {error && <div className="error banner">{error}</div>}
      {notice && <div className="success banner">{notice}</div>}

      <section className="stats">
        <article>
          <small>Total licences</small>
          <strong>{rows.length}</strong>
        </article>
        <article>
          <small>Active</small>
          <strong>{activeCount}</strong>
        </article>
        <article>
          <small>Trials</small>
          <strong>{trialCount}</strong>
        </article>
        <article>
          <small>Lifetime</small>
          <strong>{lifetimeCount}</strong>
        </article>
      </section>

      <section className="panel">
        <div className="sectionhead">
          <div>
            <p className="eyebrow">NEW REGISTRATION</p>
            <h2>Create clinic licence</h2>
          </div>
        </div>
        <form className="create" onSubmit={createLicense}>
          <label>
            Clinic name
            <input
              value={clinicName}
              onChange={e => setClinicName(e.target.value)}
              required
              maxLength={100}
            />
          </label>
          <label>
            Clinic email
            <input
              type="email"
              value={clinicEmail}
              onChange={e => setClinicEmail(e.target.value)}
              required
            />
          </label>
          <label>
            Clinic Firebase Project ID
            <input
              value={projectId}
              onChange={e => setProjectId(e.target.value)}
              required
              pattern="[a-z][a-z0-9-]{4,29}"
              title="Enter the exact Firebase Project ID"
            />
          </label>
          <label>
            Licence type
            <select
              value={licenseType}
              onChange={e => setLicenseType(e.target.value as LicenseType)}
            >
              <option value="TRIAL">Trial</option>
              <option value="LIFETIME">Lifetime</option>
            </select>
          </label>
          <label>
            Start date (optional)
            <input
              type="date"
              value={startDate}
              onChange={e => setStartDate(e.target.value)}
            />
          </label>
          {licenseType === "TRIAL" && (
            <>
              <label>
                Trial duration (days)
                <input
                  type="number"
                  min="1"
                  max="3650"
                  step="1"
                  value={durationDays}
                  onChange={e => setDurationDays(e.target.value)}
                  disabled={Boolean(expiryDate)}
                />
              </label>
              <label>
                Or exact expiry date (optional)
                <input
                  type="date"
                  value={expiryDate}
                  onChange={e => setExpiryDate(e.target.value)}
                />
              </label>
            </>
          )}
          <button disabled={busy}>{busy ? "Creating…" : "Create licence"}</button>
        </form>
        <p className="hint">
          Each Firebase Project ID can only hold one licence record. Lifetime licences record no
          expiry date and cannot be suspended via routine trial actions.
        </p>
      </section>

      <section className="panel">
        <div className="sectionhead">
          <div>
            <p className="eyebrow">LICENCE REGISTER</p>
            <h2>Registered clinics</h2>
          </div>
          <div className="filters">
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value as "ALL" | LicenseStatus)}
            >
              <option value="ALL">All statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="PAUSED">Paused</option>
              <option value="EXPIRED">Expired</option>
            </select>
            <input
              className="search"
              placeholder="Search clinic, email or project ID"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
        </div>

        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Clinic</th>
                <th>Firebase Project ID</th>
                <th>Type</th>
                <th>Status</th>
                <th>Start</th>
                <th>Expires</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map(row => {
                const effectiveStatus = resolveEffectiveStatus(row);
                const isBusyRow = rowBusyId === row.id;
                const remaining =
                  row.licenseType === "TRIAL" && row.expiresAt
                    ? computeDaysRemaining(row.expiresAt.toDate())
                    : null;
                const isEditing = editingRowId === row.id;
                const isViewingHistory = historyRowId === row.id;

                return (
                  <Fragment key={row.id}>
                    <tr>
                      <td>
                        <strong>{row.clinicName}</strong>
                        <small>{row.clinicEmail}</small>
                      </td>
                      <td>
                        <code>{row.clinicProjectId}</code>
                      </td>
                      <td>{row.licenseType}</td>
                      <td>
                        <span className={"pill " + effectiveStatus.toLowerCase()}>
                          {effectiveStatus}
                        </span>
                      </td>
                      <td>{formatDate(row.startsAt, "—")}</td>
                      <td>
                        {row.licenseType === "LIFETIME" ? (
                          "Never"
                        ) : (
                          <>
                            {formatDate(row.expiresAt, "—")}
                            {remaining !== null && effectiveStatus !== "EXPIRED" && (
                              <small>{remaining} days left</small>
                            )}
                          </>
                        )}
                      </td>
                      <td className="actions">
                        {row.licenseType === "TRIAL" && (
                          <>
                            {effectiveStatus === "PAUSED" && (
                              <button
                                className="small"
                                disabled={isBusyRow}
                                onClick={() => void pauseOrResumeOrExpire(row, "resume")}
                              >
                                Resume
                              </button>
                            )}
                            {effectiveStatus === "ACTIVE" && (
                              <button
                                className="small secondary"
                                disabled={isBusyRow}
                                onClick={() => void pauseOrResumeOrExpire(row, "pause")}
                              >
                                Pause
                              </button>
                            )}
                            <button
                              className="small secondary"
                              disabled={isBusyRow}
                              onClick={() => {
                                setEditingRowId(isEditing ? "" : row.id);
                                setExtendDaysInput("30");
                                setExtendDateInput("");
                              }}
                            >
                              {effectiveStatus === "EXPIRED" ? "Reactivate" : "Extend"}
                            </button>
                            <button
                              className="small"
                              disabled={isBusyRow}
                              onClick={() => void upgradeToLifetime(row)}
                            >
                              Upgrade Lifetime
                            </button>
                            {effectiveStatus !== "EXPIRED" && (
                              <button
                                className="small danger"
                                disabled={isBusyRow}
                                onClick={() => void pauseOrResumeOrExpire(row, "expire")}
                              >
                                Expire
                              </button>
                            )}
                          </>
                        )}
                        <button
                          className="small outline-btn"
                          onClick={() => setHistoryRowId(isViewingHistory ? "" : row.id)}
                        >
                          {isViewingHistory ? "Hide Log" : `History (${row.history?.length || 0})`}
                        </button>
                      </td>
                    </tr>

                    {isEditing && row.licenseType === "TRIAL" && (
                      <tr className="drawer-row">
                        <td colSpan={7}>
                          <div className="drawer-box">
                            <strong>
                              {effectiveStatus === "EXPIRED"
                                ? `Reactivate trial for ${row.clinicName}`
                                : `Extend trial expiry for ${row.clinicName}`}
                            </strong>
                            <div className="drawer-controls">
                              <button
                                type="button"
                                className="small"
                                disabled={isBusyRow}
                                onClick={() =>
                                  void applyTrialExtension(row, {
                                    extraDays: 30,
                                    isReactivation: effectiveStatus === "EXPIRED"
                                  })
                                }
                              >
                                +30 days
                              </button>
                              <button
                                type="button"
                                className="small"
                                disabled={isBusyRow}
                                onClick={() =>
                                  void applyTrialExtension(row, {
                                    extraDays: 90,
                                    isReactivation: effectiveStatus === "EXPIRED"
                                  })
                                }
                              >
                                +90 days
                              </button>
                              <input
                                type="number"
                                min="1"
                                max="3650"
                                step="1"
                                value={extendDaysInput}
                                onChange={e => setExtendDaysInput(e.target.value)}
                                placeholder="Days"
                                style={{ width: "90px" }}
                              />
                              <button
                                type="button"
                                className="small secondary"
                                disabled={isBusyRow}
                                onClick={() =>
                                  void applyTrialExtension(row, {
                                    extraDays: Number(extendDaysInput),
                                    isReactivation: effectiveStatus === "EXPIRED"
                                  })
                                }
                              >
                                Apply days
                              </button>
                              <input
                                type="date"
                                value={extendDateInput}
                                onChange={e => setExtendDateInput(e.target.value)}
                              />
                              <button
                                type="button"
                                className="small secondary"
                                disabled={isBusyRow || !extendDateInput}
                                onClick={() =>
                                  void applyTrialExtension(row, {
                                    explicitDateStr: extendDateInput,
                                    isReactivation: effectiveStatus === "EXPIRED"
                                  })
                                }
                              >
                                Set expiry date
                              </button>
                              <button
                                type="button"
                                className="small outline-btn"
                                onClick={() => setEditingRowId("")}
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}

                    {isViewingHistory && (
                      <tr className="drawer-row">
                        <td colSpan={7}>
                          <div className="drawer-box">
                            <strong>
                              Licence Details &amp; Administrative Change History — {row.clinicName}
                            </strong>
                            <p className="muted small-text">
                              Project: <code>{row.clinicProjectId}</code> · Type:{" "}
                              <strong>{row.licenseType}</strong> · Status:{" "}
                              <strong>{effectiveStatus}</strong> · Started:{" "}
                              {formatDate(row.startsAt, "—")} · Expires:{" "}
                              {row.licenseType === "LIFETIME" ? "Never" : formatDate(row.expiresAt, "—")}
                            </p>
                            {row.history && row.history.length > 0 ? (
                              <ul className="history-list">
                                {[...row.history].reverse().map((item, idx) => (
                                  <li key={`${item.atIso}-${idx}`}>
                                    <span className="pill">{item.action}</span>
                                    <span>{item.summary}</span>
                                    <small>
                                      {formatDateTimeIso(item.atIso)} · {item.actorEmail}
                                    </small>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className="muted small-text">
                                No administrative change log recorded on this legacy document yet.
                                Future pause, resume, extend, or upgrade actions will be logged here.
                              </p>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              {visibleRows.length === 0 && (
                <tr>
                  <td colSpan={7} className="empty">
                    No matching licences yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <footer>
        ClinicQueue Master Control · Licence metadata only · Patient data remains in each clinic
        Firebase project
      </footer>
    </main>
  );
}