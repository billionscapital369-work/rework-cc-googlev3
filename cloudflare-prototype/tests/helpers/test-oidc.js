import { webcrypto } from "node:crypto";

/**
 * Test-only fixture helper: mints an RS256 signed token and matching JWK key pair.
 * Strictly isolated to tests/; never bundled or imported by production Worker code.
 */
export async function createTestRs256IdToken(
  payload,
  { kid = "test-kid-1", issuer = "https://accounts.google.com", audience = "test-only-google-client-id.invalid" } = {}
) {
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
