import { webcrypto } from "node:crypto";
import { sha256Hex } from "./crypto-utils.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export async function createAccessToken(payload, secretKey, expiresInSeconds = 900) {
  const header = { alg: "HS256", typ: "JWT" };
  const now = Math.floor(Date.now() / 1000);
  const body = {
    ...payload,
    iat: now,
    exp: now + expiresInSeconds
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedBody = base64UrlEncode(JSON.stringify(body));
  const signingInput = `${encodedHeader}.${encodedBody}`;
  
  const signature = await signHmacSha256(signingInput, secretKey);
  return `${signingInput}.${signature}`;
}

export async function verifyAccessToken(token, secretKey) {
  if (!token || typeof token !== "string") throw new Error("INVALID_TOKEN");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("INVALID_TOKEN_FORMAT");

  const [encodedHeader, encodedBody, signature] = parts;
  const signingInput = `${encodedHeader}.${encodedBody}`;
  
  const expectedSignature = await signHmacSha256(signingInput, secretKey);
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
  if (body.exp && body.exp < now) {
    throw new Error("TOKEN_EXPIRED");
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
