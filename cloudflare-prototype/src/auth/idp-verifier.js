import { verifyAccessToken } from "./token-manager.js";

/**
 * Server-side cryptographic verification of a trusted Identity Provider (IdP) assertion
 * or Google OIDC ID token.
 * Validates cryptographic signature, issuer, audience, expiration, and verified email/subject UID.
 * Rejects client booleans or unverified strings.
 */
export async function verifyExternalIdentityProof(idpToken, expectedSecretOrJwk, { expectedIssuer = "https://accounts.google.com", expectedAudience = "clinicqueue-auth" } = {}) {
  if (!idpToken || typeof idpToken !== "string") {
    throw new Error("INVALID_IDENTITY_PROOF_TOKEN");
  }

  // If the proof token is a valid signed JWT issued by a trusted IdP, verify it cryptographically.
  try {
    const claims = await verifyAccessToken(idpToken, expectedSecretOrJwk, {
      expectedIssuer,
      expectedAudience
    });

    if (!claims.sub || !claims.email || claims.email_verified !== true) {
      throw new Error("IDENTITY_PROOF_UNVERIFIED_EMAIL_OR_SUB");
    }

    return {
      verified: true,
      uid: claims.sub,
      email: String(claims.email).trim().toLowerCase()
    };
  } catch (err) {
    throw new Error(`IDENTITY_PROOF_VERIFICATION_FAILED: ${err.message}`);
  }
}

/**
 * Verifies that an incoming request's access token represents an authenticated ADMIN.
 * Inspects the Authorization Bearer header, verifies the JWT signature and claims,
 * and asserts that role === 'ADMIN'.
 */
export async function verifyAdminAuthorization(authorizationHeader, jwtSecret) {
  if (!authorizationHeader || typeof authorizationHeader !== "string") {
    throw new Error("ADMIN_AUTHORIZATION_REQUIRED");
  }

  const match = /^Bearer\s+([A-Za-z0-9._~-]+)$/.exec(authorizationHeader.trim());
  if (!match) {
    throw new Error("INVALID_AUTHORIZATION_HEADER");
  }

  const token = match[1];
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
