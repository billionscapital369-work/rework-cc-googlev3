# Google OIDC Identity Verification & Account Claiming

## 1. Overview
During migration from Firebase Authentication, existing clinic accounts imported with pending claims can set first-party credentials via `POST /v1/auth/claim-account` after proving ownership of their Google identity via an RS256 Google OIDC ID token.

The production verifier lives in `cloudflare-prototype/src/auth/idp-verifier.js` (`verifyProductionGoogleOidcToken`). Test RSA key/token fixtures are isolated strictly inside `cloudflare-prototype/tests/helpers/test-oidc.js`.

---

## 2. Cryptographic Verification Pipeline

1. **Structural & Header Check**: Ensures compact 3-part JWS with `alg === "RS256"` and non-empty `kid`.
2. **Official Google JWKS Fetch**: Retrieves public RSA keys exclusively from `https://www.googleapis.com/oauth2/v3/certs` (`UNTRUSTED_JWKS_URL` on any other URL). Cached up to 1 hour in memory and automatically refreshed once when encountering an uncached `kid`.
3. **RS256 Web Crypto Signature Check**: Imports JWK (`RSASSA-PKCS1-v1_5`, `SHA-256`) and verifies signature bytes using Web Crypto.
4. **Strict Claims Check**:
   - `iss` in `{"https://accounts.google.com", "accounts.google.com"}`
   - `aud === env.GOOGLE_CLIENT_ID` (server-configured OAuth Client ID)
   - `exp > now`, `nbf <= now`, reasonable `iat`
   - `email_verified === true` (strict boolean equality)
   - Non-empty `sub` and `email`
5. **Claim Binding & Duplicate Prevention**:
   - Claim tokens are single-use, hashed with SHA-256, expire, and require both `sub` and normalized `email` to match the claim target.
   - `auth_users.email` has a `UNIQUE` constraint and `claimAccount` runs inside an atomic rollback-safe transition preventing duplicate active accounts or partial claim states.

---

## 3. Caller Override Prohibition

Production HTTP handlers reject any request payload supplying `testJwks`, `expectedGoogleClientId`, `jwksUrl`, or `issuer` with HTTP `403` (`FORBIDDEN_CALLER_IDP_OVERRIDE`). Verification mode, trusted JWKS endpoint, issuer list, and expected audience are strictly server-controlled.
