import { importPKCS8, SignJWT } from "jose";

export const PROJECT_ID = "gen-lang-client-0473210133";
export const ISSUER = `https://securetoken.google.com/${PROJECT_ID}`;
const CUSTOM_TOKEN_AUDIENCE = "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit";

export function validateFirebaseClaims(claims, nowSeconds = Math.floor(Date.now() / 1000), expectedProjectId = PROJECT_ID) {
  if (!claims || typeof claims !== "object") throw new Error("UNAUTHENTICATED");
  const expectedIssuer = `https://securetoken.google.com/${expectedProjectId}`;
  if (claims.iss !== expectedIssuer || claims.aud !== expectedProjectId) throw new Error("WRONG_PROJECT");
  if (typeof claims.sub !== "string" || claims.sub.length < 1 || claims.sub.length > 128) throw new Error("INVALID_SUBJECT");
  if (!Number.isFinite(claims.exp) || claims.exp <= nowSeconds) throw new Error("TOKEN_EXPIRED");
  if (!Number.isFinite(claims.iat) || claims.iat > nowSeconds + 60) throw new Error("INVALID_ISSUED_AT");
  if (!Number.isFinite(claims.auth_time) || claims.auth_time > nowSeconds + 60) throw new Error("INVALID_AUTH_TIME");
  return { uid: claims.sub, email: typeof claims.email === "string" ? claims.email : null,
    emailVerified: claims.email_verified === true, claims };
}

export async function createLicensedCustomToken(env, uid, now = Date.now(), expectedProjectId = env?.CLINIC_PROJECT_ID || PROJECT_ID) {
  let account;
  try { account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON || ""); }
  catch { throw new Error("SERVICE_ACCOUNT_NOT_CONFIGURED"); }
  if (!account.client_email || !account.private_key) throw new Error("SERVICE_ACCOUNT_NOT_CONFIGURED");
  const issuedAt = Math.floor(now / 1000);
  const expiresAt = now + 20 * 60 * 1000;
  const key = await importPKCS8(account.private_key, "RS256");
  const token = await new SignJWT({
    uid,
    claims: {
      clinicqueue_license: true,
      clinicqueue_project: expectedProjectId,
      clinicqueue_checked_at: now,
      clinicqueue_expires_at: expiresAt
    }
  }).setProtectedHeader({ alg:"RS256", typ:"JWT" })
    .setIssuer(account.client_email).setSubject(account.client_email)
    .setAudience(CUSTOM_TOKEN_AUDIENCE).setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + 60 * 60).sign(key);
  return token;
}

export function isLicenseClaimsCurrent(claims, now = Date.now(), expectedProjectId = PROJECT_ID) {
  return Boolean(claims && claims.clinicqueue_license === true &&
    claims.clinicqueue_project === expectedProjectId &&
    Number.isSafeInteger(claims.clinicqueue_expires_at) &&
    claims.clinicqueue_expires_at > now);
}

export function isClinicRole(clinic, uid, roles) {
  if (!clinic || typeof uid !== "string" || !Array.isArray(roles)) return false;
  if (clinic.ownerUid === uid) return true;
  const fields = { staff: "staffUids", doctor: "doctorUids", receptionist: "receptionistUids" };
  return roles.some(role => {
    const field = fields[role];
    return Boolean(field && Array.isArray(clinic[field]) && clinic[field].includes(uid));
  });
}

export function corsHeaders(request, allowedOrigin) {
  const origin = request.headers.get("Origin");
  if (!origin) return { "Vary": "Origin" };
  if (origin !== allowedOrigin) throw new Error("CORS_DENIED");
  return { "Access-Control-Allow-Origin": allowedOrigin, "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Max-Age": "600",
    "Vary": "Origin" };
}
