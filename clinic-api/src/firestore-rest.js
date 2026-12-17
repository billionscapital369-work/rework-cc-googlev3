import { SignJWT, importPKCS8 } from "jose";

let cachedAccessToken = null;
let cachedExpiry = 0;

export function decodeFirestoreValue(value) {
  if (!value || typeof value !== "object") return null;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("booleanValue" in value) return value.booleanValue;
  if ("timestampValue" in value) return value.timestampValue;
  if ("nullValue" in value) return null;
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(decodeFirestoreValue);
  if ("mapValue" in value) return decodeFirestoreFields(value.mapValue.fields || {});
  return null;
}

export function decodeFirestoreFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeFirestoreValue(value)]));
}

async function accessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedAccessToken && cachedExpiry > now + 60) return cachedAccessToken;
  let account;
  try { account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON || ""); }
  catch { throw new Error("SERVICE_ACCOUNT_NOT_CONFIGURED"); }
  if (!account.client_email || !account.private_key || !account.token_uri) throw new Error("SERVICE_ACCOUNT_NOT_CONFIGURED");
  const key = await importPKCS8(account.private_key, "RS256");
  const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/datastore" })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(account.client_email).setSubject(account.client_email)
    .setAudience(account.token_uri).setIssuedAt(now).setExpirationTime(now + 3600).sign(key);
  const response = await fetch(account.token_uri, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion })
  });
  if (!response.ok) throw new Error("SERVICE_ACCOUNT_TOKEN_FAILED");
  const result = await response.json();
  if (typeof result.access_token !== "string" || !Number.isFinite(result.expires_in)) throw new Error("SERVICE_ACCOUNT_TOKEN_FAILED");
  cachedAccessToken = result.access_token;
  cachedExpiry = now + result.expires_in;
  return cachedAccessToken;
}

export async function firestoreRequest(env, path, init = {}) {
  const database = env.FIRESTORE_DATABASE_ID;
  const project = env.CLINIC_PROJECT_ID;
  if (!database || !project || !/^[-A-Za-z0-9_]+$/.test(database)) throw new Error("FIRESTORE_NOT_CONFIGURED");
  const token = await accessToken(env);
  const suffix = path.startsWith(":") ? path : "/" + path;
  const url = "https://firestore.googleapis.com/v1/projects/" + encodeURIComponent(project) +
    "/databases/" + encodeURIComponent(database) + "/documents" + suffix;
  const response = await fetch(url, {
    ...init, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", ...(init.headers || {}) }
  });
  if (response.status === 404) {
    let serviceAccount = "unknown";
    try { serviceAccount = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON || "{}").client_email || "unknown"; } catch {}
    console.warn("Firestore document not found", {
      status: response.status,
      project,
      database,
      path,
      serviceAccount
    });
    return null;
  }
  if (!response.ok) {
    console.error("Firestore REST request failed", {
      status: response.status,
      project,
      database,
      path
    });
    throw new Error("FIRESTORE_REQUEST_FAILED");
  }
  if (response.status === 204) return {};
  return response.json();
}

export async function getClinic(env, clinicId) {
  const doc = await firestoreRequest(env, "clinics/" + encodeURIComponent(clinicId));
  if (!doc) return null;
  return { id: clinicId, ...decodeFirestoreFields(doc.fields || {}) };
}

export async function listActiveClinics(env) {
  const result = await firestoreRequest(env, "clinics?pageSize=100");
  return (result?.documents || []).map(doc => ({
    id: doc.name.split("/").pop(), ...decodeFirestoreFields(doc.fields || {})
  })).filter(clinic => clinic.active === true);
}

export async function getClinicSubdocument(env, clinicId, collection, documentId) {
  const doc = await firestoreRequest(env, "clinics/" + encodeURIComponent(clinicId) + "/" +
    collection + "/" + encodeURIComponent(documentId));
  return doc ? decodeFirestoreFields(doc.fields || {}) : null;
}


async function listClinicCollection(env, clinicId, collection) {
  const documents = [];
  let pageToken = "";
  do {
    const tokenQuery = pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : "";
    const result = await firestoreRequest(
      env,
      "clinics/" + encodeURIComponent(clinicId) + "/" + collection + "?pageSize=100" + tokenQuery
    );
    documents.push(...(result?.documents || []));
    pageToken = result?.nextPageToken || "";
  } while (pageToken);
  return documents.map(doc => ({
    ...decodeFirestoreFields(doc.fields || {}),
    id: doc.name.split("/").pop()
  }));
}

export async function listClinicDoctorDirectory(env, clinicId) {
  const doctors = await listClinicCollection(env, clinicId, "doctors");
  const activeDoctors = doctors.filter(doctor => doctor.active === true && doctor.isRemoved !== true);
  const clinic = await getClinic(env, clinicId);
  // DR001 is the canonical owner/primary doctor record. Do not append a second
  // legacy clinic-profile entry when DR001 already exists (even if inactive/removed).
  const hasPrimaryDoctorRecord = doctors.some(doctor =>
    doctor.id === "DR001" || String(doctor.doctorId || "").toUpperCase() === "DR001" || doctor.id === "legacy-primary"
  );
  const legacyAdded = Boolean(clinic?.doctorName && !hasPrimaryDoctorRecord);
  if (legacyAdded) {
    activeDoctors.push({ id:"legacy-primary", doctorId:"legacy-primary", clinicId, name:clinic.doctorName,
      specialization:clinic.doctorSpecialization || "", active:true, legacy:true });
  }
  activeDoctors.sort((a, b) => {
    const numA = (a.doctorId || a.id || "").match(/^DR0*(\d+)$/i)?.[1];
    const numB = (b.doctorId || b.id || "").match(/^DR0*(\d+)$/i)?.[1];
    const valA = numA ? parseInt(numA, 10) : (a.id === "legacy-primary" ? 1 : 999999);
    const valB = numB ? parseInt(numB, 10) : (b.id === "legacy-primary" ? 1 : 999999);
    if (valA !== valB) return valA - valB;
    return (a.doctorId || a.id || "").localeCompare(b.doctorId || b.id || "");
  });
  return {
    doctors: activeDoctors,
    diagnostics: {
      firestoreRecords: doctors.length,
      activeRecords: doctors.filter(doctor => doctor.active === true && doctor.isRemoved !== true).length,
      inactiveRecords: doctors.filter(doctor => doctor.active !== true).length,
      removedRecords: doctors.filter(doctor => doctor.isRemoved === true).length,
      legacyAdded,
      returnedDoctors: activeDoctors.length
    }
  };
}
export async function listClinicDoctors(env, clinicId) {
  return (await listClinicDoctorDirectory(env, clinicId)).doctors;
}
export async function listAllClinicDoctorsRaw(env, clinicId) {
  return listClinicCollection(env, clinicId, "doctors");
}
export async function listAllClinicReceptionistsRaw(env, clinicId) {
  return listClinicCollection(env, clinicId, "receptionists");
}
export async function patchFirestoreDocument(env, path, fieldsObj, fieldPaths) {
  const params = fieldPaths.map(p => "updateMask.fieldPaths=" + encodeURIComponent(p)).join("&");
  return firestoreRequest(env, path + "?" + params, {
    method: "PATCH",
    body: JSON.stringify({ fields: fieldsObj })
  });
}
export async function getClinicDoctor(env, clinicId, doctorId) {
  const doc = await firestoreRequest(env, "clinics/" + encodeURIComponent(clinicId) + "/doctors/" + encodeURIComponent(doctorId));
  if (doc) return { id:doctorId, ...decodeFirestoreFields(doc.fields || {}) };
  if (doctorId === "legacy-primary") {
    const clinic = await getClinic(env, clinicId);
    return clinic?.doctorName ? { id:doctorId, doctorId:"legacy-primary", clinicId, name:clinic.doctorName,
      specialization:clinic.doctorSpecialization || "", active:true, legacy:true } : null;
  }
  return null;
}
