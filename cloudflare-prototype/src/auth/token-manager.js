import { webcrypto } from "node:crypto";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const KNOWN_UNSAFE_SECRETS = new Set([
  "default_super_secure_prototype_jwt_secret_32_bytes_min",
  "changeme",
  "placeholder",
  "secret",
  "jwt_secret"
]);

const PLACEHOLDER_SECRET_PATTERNS = [
  /^replace[-_ ]?with/i,
  /^your[-_ ]/i,
  /^<[^>]+>$/,
  /^todo/i,
  /^example/i,
  /^demo/i
];

export function assertSecureJwtSecret(secretKey) {
  if (!secretKey || typeof secretKey !== "string") {
    throw new Error("SECURE_JWT_SECRET_REQUIRED");
  }
  const trimmed = secretKey.trim();
  const byteLength = encoder.encode(trimmed).length;
  if (byteLength < 32) {
    throw new Error("SECURE_JWT_SECRET_REQUIRED");
  }
  if (KNOWN_UNSAFE_SECRETS.has(trimmed.toLowerCase()) || PLACEHOLDER_SECRET_PATTERNS.some((p) => p.test(trimmed))) {
    throw new Error("SECURE_JWT_SECRET_REQUIRED");
  }
  if (new Set(trimmed).size < 8) {
    throw new Error("SECURE_JWT_SECRET_REQUIRED");
  }
  return trimmed;
}

export async function createAccessToken(
  payload,
  secretKey,
  { expiresInSeconds = 900, issuer = "clinicqueue-auth", audience = "clinicqueue-client" } = {}
) {
  const validSecret = assertSecureJwtSecret(secretKey);

  const header = { alg: "HS256", typ: "JWT" };
  const now = Math.floor(Date.now() / 1000);
  const body = {
    ...payload,
    iss: issuer,
    aud: audience,
    iat: now,
    exp: now + expiresInSeconds
  };

  if ((!body.uid && !body.sub) || !body.role) {
    throw new Error("JWT_PAYLOAD_MISSING_REQUIRED_CLAIMS");
  }

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedBody = base64UrlEncode(JSON.stringify(body));
  const signingInput = `${encodedHeader}.${encodedBody}`;

  const signature = await signHmacSha256(signingInput, validSecret);
  return `${signingInput}.${signature}`;
}

export async function verifyAccessToken(
  token,
  secretKey,
  { expectedIssuer = "clinicqueue-auth", expectedAudience = "clinicqueue-client" } = {}
) {
  const validSecret = assertSecureJwtSecret(secretKey);
  if (!token || typeof token !== "string") throw new Error("INVALID_TOKEN");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("INVALID_TOKEN_FORMAT");

  const [encodedHeader, encodedBody, signature] = parts;

  let header;
  try {
    header = JSON.parse(base64UrlDecode(encodedHeader));
  } catch {
    throw new Error("INVALID_TOKEN_HEADER");
  }

  if (header?.alg !== "HS256") {
    throw new Error("UNSUPPORTED_JWT_ALGORITHM");
  }

  const signingInput = `${encodedHeader}.${encodedBody}`;
  const expectedSignature = await signHmacSha256(signingInput, validSecret);
  if (!timingSafeEqualStr(signature, expectedSignature)) {
    throw new Error("INVALID_TOKEN_SIGNATURE");
  }

  let body;
  try {
    body = JSON.parse(base64UrlDecode(encodedBody));
  } catch {
    throw new Error("INVALID_TOKEN_PAYLOAD");
  }

  const now = Math.floor(Date.now() / 1000);
  if (!body.exp || typeof body.exp !== "number") {
    throw new Error("TOKEN_MISSING_EXPIRATION");
  }
  if (body.exp <= now) {
    throw new Error("TOKEN_EXPIRED");
  }

  if (expectedIssuer && body.iss !== expectedIssuer) {
    throw new Error("INVALID_TOKEN_ISSUER");
  }

  if (expectedAudience && body.aud !== expectedAudience) {
    throw new Error("INVALID_TOKEN_AUDIENCE");
  }

  if ((!body.uid && !body.sub) || !body.role || !["PATIENT", "DOCTOR", "RECEPTIONIST", "ADMIN"].includes(body.role)) {
    throw new Error("INVALID_TOKEN_CLAIMS");
  }

  return body;
}

async function signHmacSha256(data, secret) {
  const key = await webcrypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await webcrypto.subtle.sign("HMAC", key, encoder.encode(data));
  return base64UrlEncodeBytes(new Uint8Array(sig));
}

function timingSafeEqualStr(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function base64UrlEncode(str) {
  return base64UrlEncodeBytes(encoder.encode(str));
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
  let base64 = str.replace(/-/g, "+").replace(/_/g, "/");
  while (base64.length % 4) {
    base64 += "=";
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return decoder.decode(bytes);
}
