import { webcrypto } from "node:crypto";

const encoder = new TextEncoder();

export async function hashPassword(password, existingSalt = null, iterations = 100000) {
  const salt = existingSalt ? Buffer.from(existingSalt, "hex") : webcrypto.getRandomValues(new Uint8Array(16));
  const keyData = encoder.encode(password);
  
  const key = await webcrypto.subtle.importKey(
    "raw",
    keyData,
    { name: "PBKDF2" },
    false,
    ["deriveBits"]
  );

  const derivedBits = await webcrypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt,
      iterations,
      hash: "SHA-256"
    },
    key,
    256
  );

  const passwordHash = Buffer.from(derivedBits).toString("hex");
  const saltHex = Buffer.from(salt).toString("hex");

  return { passwordHash, salt: saltHex, iterations };
}

export async function verifyPassword(password, storedHash, storedSalt, iterations = 100000) {
  if (!password || !storedHash || !storedSalt) return false;
  const { passwordHash } = await hashPassword(password, storedSalt, iterations);
  return timingSafeEqualHex(passwordHash, storedHash);
}

export function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

export function generateCryptoToken(byteLength = 32) {
  const buffer = webcrypto.getRandomValues(new Uint8Array(byteLength));
  return Buffer.from(buffer).toString("hex");
}

export async function sha256Hex(plainText) {
  const data = encoder.encode(plainText);
  const hashBuffer = await webcrypto.subtle.digest("SHA-256", data);
  return Buffer.from(hashBuffer).toString("hex");
}
