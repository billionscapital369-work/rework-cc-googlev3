import { webcrypto } from "node:crypto";

const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const JWKS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

let cachedJwks = null;
let cacheFetchedAt = 0;

async function fetchGoogleJwks(jwksUrl = "https://www.googleapis.com/oauth2/v3/certs", { fetchImpl = globalThis.fetch } = {}) {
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
 * Creates an RS256 signed test token and matching JWK public/private key pair
 * for isolated testing without requiring live external network calls to Google.
 */
export async function createTestRs256IdToken(payload, { kid = "test-kid-1", issuer = "https://accounts.google.com", audience = "clinicqueue-auth-client-id.apps.googleusercontent.com" } = {}) {
  const { publicKey, privateKey } = await webcrypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256"
    },
    true,
    ["sign", "verify"]
  );

  const exportedPub = await webcrypto.subtle.exportKey("jwk", publicKey);
  const jwk = { ...exportedPub, kid, use: "sig", alg: "RS256" };

  const header = { alg: "RS256", typ: "JWT", kid };
  const now = Math.floor(Date.now() / 1000);
  const body = {
    iss: issuer,
    aud: audience,
    iat: now,
    exp: now + 3600,
    email_verified: true,
    ...payload
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(body));
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  const encoder = new TextEncoder();
  const signature = await webcrypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    encoder.encode(signingInput)
  );

  const encodedSignature = base64UrlEncodeBytes(new Uint8Array(signature));
  const idToken = `${signingInput}.${encodedSignature}`;

  const testJwks = { keys: [jwk] };
  return { idToken, testJwks };
}

/**
 * Verifies a genuine Google OIDC ID token using RS256 and public keys from Google's JWKS endpoint or test JWKS.
 */
export async function verifyGoogleOidcToken(idToken, { expectedClientId, jwksUrl = "https://www.googleapis.com/oauth2/v3/certs", fetchImpl = globalThis.fetch, testJwks = null } = {}) {
  if (!expectedClientId || typeof expectedClientId !== "string") {
    throw new Error("SECURE_GOOGLE_CLIENT_ID_REQUIRED");
  }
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

  if (header.alg !== "RS256") {
    throw new Error("UNSUPPORTED_TOKEN_ALGORITHM");
  }

  const kid = header.kid;
  if (!kid) {
    throw new Error("MISSING_TOKEN_KID");
  }

  let jwks = testJwks || (await fetchGoogleJwks(jwksUrl, { fetchImpl }));
  let jwk = jwks.keys.find((k) => k.kid === kid);

  if (!jwk && !testJwks) {
    cachedJwks = null;
    jwks = await fetchGoogleJwks(jwksUrl, { fetchImpl });
    jwk = jwks.keys.find((k) => k.kid === kid);
  }

  if (!jwk) {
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
  if (!payload.exp || typeof payload.exp !== "number" || payload.exp < now) {
    throw new Error("TOKEN_EXPIRED");
  }
  if (payload.nbf && typeof payload.nbf === "number" && payload.nbf > now) {
    throw new Error("TOKEN_NOT_YET_VALID");
  }
  if (payload.iat && typeof payload.iat === "number" && payload.iat > now + 300) {
    throw new Error("INVALID_TOKEN_ISSUED_AT");
  }

  if (!GOOGLE_ISSUERS.has(payload.iss)) {
    throw new Error("INVALID_TOKEN_ISSUER");
  }

  if (payload.aud !== expectedClientId) {
    throw new Error("INVALID_TOKEN_AUDIENCE");
  }

  if (payload.email_verified !== true && payload.email_verified !== "true") {
    throw new Error("EMAIL_NOT_VERIFIED");
  }

  if (!payload.sub || !payload.email) {
    throw new Error("MISSING_SUBJECT_OR_EMAIL");
  }

  return {
    verified: true,
    uid: String(payload.sub),
    email: String(payload.email).trim().toLowerCase()
  };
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

function base64UrlEncode(str) {
  return base64UrlEncodeBytes(new TextEncoder().encode(str));
}

function base64UrlEncodeBytes(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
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
