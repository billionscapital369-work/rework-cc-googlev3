import { webcrypto } from "node:crypto";

const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const OFFICIAL_GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const JWKS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

let cachedJwks = null;
let cacheFetchedAt = 0;

async function fetchGoogleJwks(jwksUrl = OFFICIAL_GOOGLE_JWKS_URL, { fetchImpl = globalThis.fetch } = {}) {
  if (jwksUrl !== OFFICIAL_GOOGLE_JWKS_URL) {
    throw new Error("UNTRUSTED_JWKS_URL");
  }
  const now = Date.now();
  if (cachedJwks && now - cacheFetchedAt < JWKS_CACHE_TTL_MS) {
    return cachedJwks;
  }
  const res = await fetchImpl(jwksUrl);
  if (!res.ok) {
    throw new Error(`FAILED_TO_FETCH_GOOGLE_JWKS:${res.status}`);
  }
  const data = await res.json();
  if (!Array.isArray(data?.keys)) {
    throw new Error("INVALID_JWKS_RESPONSE");
  }
  cachedJwks = data;
  cacheFetchedAt = now;
  return cachedJwks;
}

export function resetJwksCacheForTest() {
  cachedJwks = null;
  cacheFetchedAt = 0;
}

/**
 * Verifies a Google OIDC ID token using RS256 against Google's official JWKS endpoint.
 * Internal test hooks (`testJwks` / `fetchImpl`) are accepted ONLY when provided directly
 * in server/test code—never from HTTP request payloads.
 */
export async function verifyGoogleOidcToken(
  idToken,
  { expectedClientId, jwksUrl = OFFICIAL_GOOGLE_JWKS_URL, fetchImpl = globalThis.fetch, testJwks = null } = {}
) {
  if (!expectedClientId || typeof expectedClientId !== "string" || !expectedClientId.trim()) {
    throw new Error("SECURE_GOOGLE_CLIENT_ID_REQUIRED");
  }
  const cleanClientId = expectedClientId.trim();

  if (!idToken || typeof idToken !== "string") {
    throw new Error("INVALID_ID_TOKEN");
  }

  const parts = idToken.split(".");
  if (parts.length !== 3) {
    throw new Error("INVALID_ID_TOKEN_FORMAT");
  }

  const [encodedHeader, encodedPayload, signatureBase64Url] = parts;

  let header;
  try {
    header = JSON.parse(base64UrlDecode(encodedHeader));
  } catch {
    throw new Error("INVALID_ID_TOKEN_HEADER");
  }

  if (header?.alg !== "RS256") {
    throw new Error("UNSUPPORTED_TOKEN_ALGORITHM");
  }

  const kid = header.kid;
  if (!kid || typeof kid !== "string") {
    throw new Error("MISSING_TOKEN_KID");
  }

  let jwks = testJwks || (await fetchGoogleJwks(jwksUrl, { fetchImpl }));
  let jwk = Array.isArray(jwks?.keys) ? jwks.keys.find((k) => k.kid === kid && (!k.use || k.use === "sig")) : null;

  if (!jwk && !testJwks) {
    cachedJwks = null;
    jwks = await fetchGoogleJwks(jwksUrl, { fetchImpl });
    jwk = Array.isArray(jwks?.keys) ? jwks.keys.find((k) => k.kid === kid && (!k.use || k.use === "sig")) : null;
  }

  if (!jwk || !jwk.n || !jwk.e) {
    throw new Error("UNKNOWN_TOKEN_KID");
  }

  const publicKey = await webcrypto.subtle.importKey(
    "jwk",
    {
      kty: jwk.kty || "RSA",
      n: jwk.n,
      e: jwk.e,
      alg: "RS256",
      use: "sig"
    },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );

  const encoder = new TextEncoder();
  const dataBytes = encoder.encode(`${encodedHeader}.${encodedPayload}`);
  const sigBytes = base64UrlDecodeBytes(signatureBase64Url);

  const isValid = await webcrypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    publicKey,
    sigBytes,
    dataBytes
  );

  if (!isValid) {
    throw new Error("INVALID_TOKEN_SIGNATURE");
  }

  let payload;
  try {
    payload = JSON.parse(base64UrlDecode(encodedPayload));
  } catch {
    throw new Error("INVALID_ID_TOKEN_PAYLOAD");
  }

  const now = Math.floor(Date.now() / 1000);
  if (!payload.exp || typeof payload.exp !== "number" || payload.exp <= now) {
    throw new Error("TOKEN_EXPIRED");
  }
  if (payload.nbf !== undefined && (typeof payload.nbf !== "number" || payload.nbf > now)) {
    throw new Error("TOKEN_NOT_YET_VALID");
  }
  if (payload.iat !== undefined && (typeof payload.iat !== "number" || payload.iat > now + 300)) {
    throw new Error("INVALID_TOKEN_ISSUED_AT");
  }

  if (!GOOGLE_ISSUERS.has(payload.iss)) {
    throw new Error("INVALID_TOKEN_ISSUER");
  }

  if (payload.aud !== cleanClientId) {
    throw new Error("INVALID_TOKEN_AUDIENCE");
  }

  if (payload.email_verified !== true) {
    throw new Error("EMAIL_NOT_VERIFIED");
  }

  if (!payload.sub || typeof payload.sub !== "string" || !payload.email || typeof payload.email !== "string") {
    throw new Error("MISSING_SUBJECT_OR_EMAIL");
  }

  return {
    verified: true,
    uid: payload.sub.trim(),
    email: payload.email.trim().toLowerCase()
  };
}

/**
 * Production OIDC verifier: strictly enforces Google JWKS and server-configured Client ID.
 * Never accepts testJwks or caller-supplied client IDs.
 */
export async function verifyProductionGoogleOidcToken(idToken, expectedClientId) {
  try {
    return await verifyGoogleOidcToken(idToken, {
      expectedClientId,
      jwksUrl: OFFICIAL_GOOGLE_JWKS_URL,
      fetchImpl: globalThis.fetch,
      testJwks: null
    });
  } catch (err) {
    throw new Error(`IDENTITY_PROOF_VERIFICATION_FAILED: ${err.message}`);
  }
}

export async function verifyExternalIdentityProof(idToken, expectedClientId, options = {}) {
  try {
    return await verifyGoogleOidcToken(idToken, { expectedClientId, ...options });
  } catch (err) {
    throw new Error(`IDENTITY_PROOF_VERIFICATION_FAILED: ${err.message}`);
  }
}

export async function verifyAdminAuthorization(authorizationHeader, jwtSecret) {
  if (!authorizationHeader || typeof authorizationHeader !== "string") {
    throw new Error("ADMIN_AUTHORIZATION_REQUIRED");
  }

  const match = /^Bearer\s+([A-Za-z0-9._~-]+)$/.exec(authorizationHeader.trim());
  if (!match) {
    throw new Error("INVALID_AUTHORIZATION_HEADER");
  }

  const token = match[1];
  const { verifyAccessToken } = await import("./token-manager.js");
  const claims = await verifyAccessToken(token, jwtSecret, {
    expectedIssuer: "clinicqueue-auth",
    expectedAudience: "clinicqueue-client"
  });

  if (!claims || claims.role !== "ADMIN") {
    throw new Error("FORBIDDEN_NOT_ADMIN");
  }

  return {
    adminUid: claims.uid,
    adminEmail: claims.email,
    role: claims.role
  };
}

function base64UrlDecode(str) {
  const decoder = new TextDecoder();
  return decoder.decode(base64UrlDecodeBytes(str));
}

function base64UrlDecodeBytes(str) {
  let base64 = str.replace(/-/g, "+").replace(/_/g, "/");
  while (base64.length % 4) {
    base64 += "=";
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
