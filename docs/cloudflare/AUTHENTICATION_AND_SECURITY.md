# Authentication & Security Architecture

## 1. Sovereign First-Party Authentication

ClinicQueue transitions from third-party Google Firebase Authentication to an isolated, first-party authentication service implemented in `cloudflare-prototype/src/auth/` using Web Crypto APIs standard to Cloudflare Workers and Node.js.

```
+---------------------------------------------------------------------------------+
|                                 AuthService                                     |
+---------------------------------------------------------------------------------+
|  1. PBKDF2-SHA256 Hashing (100,000 iterations, 16-byte CSPRNG salt)              |
|  2. Constant-Time Hex Verification (Timing-attack immune)                       |
|  3. Rate Throttling (5 failed attempts -> 15 min lockout per IP & email)        |
|  4. HS256 Access Token Issuance (15 min TTL, strict claims: iss, aud, uid, role)|
|  5. Refresh Token Family Rotation & Immediate Replay Reuse Invalidation         |
|  6. Single-Use Password Resets (15 min TTL, SHA-256 token hashing)              |
|  7. Cryptographic Account Claim Verification (RS256 Google OIDC)                |
+---------------------------------------------------------------------------------+
```

---

## 2. Password Security & Storage

### 2.1 PBKDF2-SHA256 Parameter Specifications
- **Algorithm**: `PBKDF2` with `HMAC-SHA-256`.
- **Iteration Count**: `100,000` rounds (OWASP recommended baseline for PBKDF2-HMAC-SHA256).
- **Salt**: 16 bytes generated via `crypto.getRandomValues(new Uint8Array(16))`.
- **Key Length**: 32 bytes (256 bits).
- **Storage Format**:
  - `salt`: Hexadecimal string.
  - `password_hash`: Hexadecimal string.
  - `iterations`: Integer (`100000`).

### 2.2 Constant-Time Verification
Verification uses constant-time hexadecimal byte comparison (`timingSafeEqual` in Node / XOR accumulator loop in Web Crypto) to eliminate side-channel timing attacks that leak password byte prefixes.

---

## 3. JWT Access Token Specification

- **Algorithm**: `HS256` (HMAC using SHA-256).
- **Secret Requirement**: Min 32 bytes (256 bits); verified by `config-guard.js` on boot.
- **Header**: `{"alg": "HS256", "typ": "JWT"}`
- **Payload Schema**:
  ```json
  {
    "sub": "u_a8b9c0d1e2f3",
    "uid": "u_a8b9c0d1e2f3",
    "email": "doctor@clinic.com",
    "role": "DOCTOR",
    "iss": "clinicqueue-auth",
    "aud": "clinicqueue-app",
    "iat": 1797500000,
    "exp": 1797500900
  }
  ```
- **Validity Checks**:
  1. Signature verification against secret key.
  2. Clock expiration check (`exp > now`).
  3. Header algorithm verification (`alg === 'HS256'`).
  4. Issuer verification (`iss === 'clinicqueue-auth'`).
  5. Audience verification (`aud === 'clinicqueue-app'`).
  6. Required claim presence (`uid`/`sub`, `role`).

---

## 4. Refresh Token Lifecycle & Replay Attack Defense

Refresh tokens allow long-lived client sessions (30 days) while keeping access token TTL short (15 minutes).

### 4.1 Token Rotation Protocol
1. Client presents refresh token `R1`.
2. Server computes `SHA-256(R1)` and queries `refresh_tokens`.
3. If valid and `revoked == 0`:
   - `R1` is marked `revoked = 1`.
   - New refresh token `R2` is issued belonging to the same `family_id`.
   - New access token is returned.

### 4.2 Replay & Theft Detection
If a previously revoked refresh token `R1` is ever presented again:
- The server identifies this as a potential session hijack or replay attack.
- All tokens sharing the same `family_id` are immediately revoked:
  ```sql
  UPDATE refresh_tokens SET revoked = 1 WHERE family_id = ?
  ```
- The client receives `REFRESH_TOKEN_REUSE_DETECTED` (HTTP 401) and must re-authenticate.

---

## 5. Brute-Force & Abuse Mitigation
- **Login Throttling**: Tracked in `login_throttling` table.
- Dual-key tracking: `email:<cleanEmail>` and `ip:<clientIp>`.
- After 5 consecutive failed attempts, all authentication requests for that identifier are rejected with HTTP 429 (`TOO_MANY_REQUESTS`) until `lockout_until` expires (15 minutes).
- Successful login immediately resets the failure counter.
