# Google OIDC Identity Verification & Account Claiming

## 1. Overview
During the transition from Firebase Authentication to sovereign Cloudflare Authentication, existing clinic staff who previously authenticated via Google Sign-In can securely claim their first-party ClinicQueue account using their verified Google identity.

The implementation is located in `cloudflare-prototype/src/auth/idp-verifier.js` and adheres to zero-trust cryptographic verification rules.

---

## 2. Cryptographic Verification Pipeline

```
Client Google ID Token
       │
       ▼
1. Split JWT (header.payload.signature)
       │
       ▼
2. Verify Header `alg === 'RS256'` & Extract `kid`
       │
       ▼
3. Retrieve Google Public Key from JWKS
   (https://www.googleapis.com/oauth2/v3/certs)
   [Cached 1 hour in memory; dynamic refresh on unknown kid]
       │
       ▼
4. Web Crypto RSASSA-PKCS1-v1_5 Signature Verification
       │
       ▼
5. Strict Payload Claims Validation:
   - `iss` ∈ {'https://accounts.google.com', 'accounts.google.com'}
   - `aud` === `GOOGLE_CLIENT_ID` (from server environment)
   - `exp` > currentTime (Clock skew tolerance: 0s)
   - `email_verified` === true (Boolean check on parsed payload)
       │
       ▼
6. Match Verified Claims to Target Account:
   - `sub` (Google UID) === `target_uid` OR matches migrated Firebase mapping
   - `email` (case-insensitive) === `target_email`
       │
       ▼
7. Atomic D1 Transition to ACTIVE first-party password credentials
```

---

## 3. Strict Security Defenses

### 3.1 Prohibition of Client-Supplied Booleans
Client requests containing flags such as `isVerified: true` or `verifiedIdentityProof: true` are completely ignored and stripped. Only genuine cryptographically verified assertions from Google's signing keys can satisfy the server identity requirement.

### 3.2 Dynamic JWKS Key Rotation
Google rotates its RSA public keys on an unannounced schedule. The verifier:
1. Maintains an in-memory cache of keys (`cachedJwks`) for 1 hour.
2. If a token presents an unknown `kid`, the cache is invalidated and the latest keys are immediately fetched from Google.
3. If the `kid` still does not exist, the token is rejected with `UNKNOWN_TOKEN_KID`.

### 3.3 Target Identity Divergence Rejection
Even if a token is signed by Google, the claim will fail closed if:
- The token's verified `email` does not match the claim's registered target email.
- The token's verified `sub` does not match the account's existing user identifier.
- The claim token has expired or has already been consumed (`used = 1`).

### 3.4 Administrative Authorization Guard
Account claim invitations can only be initiated by verified clinic administrators. The `verifyAdminAuthorization` guard ensures that the caller's JWT access token carries the `ADMIN` role before issuing an account claim ticket.
