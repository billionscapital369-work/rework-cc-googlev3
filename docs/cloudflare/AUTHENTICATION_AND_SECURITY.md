# Authentication & Security Architecture

## 1. Sovereign First-Party Authentication

ClinicQueue implements an isolated first-party authentication service in `cloudflare-prototype/src/auth/` using Web Crypto APIs compatible with Cloudflare Workers and Node.js:

1. **PBKDF2-SHA256 Password Hashing**: `100,000` rounds with 16-byte CSPRNG salt and 32-byte derived key.
2. **Constant-Time Verification**: `timingSafeEqualHex` prevents timing side channels.
3. **CF-Connecting-IP + Email Rate Throttling**: Tracks failed attempts in `login_throttling` keyed strictly by `ip:<CF-Connecting-IP>` and `email:<cleanEmail>`. Unverified forwarding headers (`X-Forwarded-For`) and client body `clientIp` overrides are ignored.
4. **HS256 Access Tokens**: 15-minute TTL (`expiresIn: 900`) signed using `env.SESSION_JWT_SECRET` (minimum 32 bytes, >= 8 distinct characters; fail-closed if missing, weak, or matching any default/placeholder string).
5. **Refresh Token Rotation & Replay Defense**: 30-day opaque refresh tokens stored as SHA-256 hashes; presenting any revoked token revokes the entire `family_id` (`REFRESH_TOKEN_REUSE_DETECTED`).
6. **Privilege Escalation Prevention**: Public `POST /v1/auth/register` only creates `PATIENT` accounts (`403 FORBIDDEN_ROLE_ASSIGNMENT` otherwise). Staff memberships (`DOCTOR` / `RECEPTIONIST`) require clinic-owner/admin `staff_invitations` (single-use, expiring, clinic-bound, identity-bound).
7. **Google OIDC Account Claiming**: Official Google JWKS RS256 verification tied strictly to server `GOOGLE_CLIENT_ID`.

---

## 2. JWT Access Token Specification

- **Algorithm**: `HS256`
- **Secret Validation (`assertSecureJwtSecret`)**: Enforces `>= 32` UTF-8 bytes, `>= 8` distinct characters, and rejects known test/default strings (`default_super_secure_prototype_jwt_secret_32_bytes_min`, `CHANGEME`, etc.).
- **Payload Claims**:
  ```json
  {
    "sub": "u_a8b9c0d1e2f3",
    "uid": "u_a8b9c0d1e2f3",
    "email": "doctor@clinic.com",
    "role": "DOCTOR",
    "iss": "clinicqueue-auth",
    "aud": "clinicqueue-client",
    "iat": 1797500000,
    "exp": 1797500900
  }
  ```
- **Validation**: Enforces `alg === "HS256"`, valid HMAC-SHA256 signature, `exp > now`, `iss === "clinicqueue-auth"`, `aud === "clinicqueue-client"`, and valid global role (`PATIENT`, `DOCTOR`, `RECEPTIONIST`, `ADMIN`).

---

## 3. Clinic Authorization & WebSocket Security

- **Clinic Isolation**: All clinic operational routes look up `clinic_memberships` / `clinics.owner_uid` for the requested `clinicId` before allowing access or forwarding to Durable Objects.
- **CORS Discipline**: Missing, wildcard (`*`), or unlisted `Origin` headers receive HTTP `403 CORS_DENIED` with `Vary: Origin`. `X-Role` is excluded from allowed/read headers.
- **WebSocket Authentication (`GET /v1/queue/ws`)**:
  - Clients authenticate via `Authorization: Bearer <accessToken>` (native OkHttp) or `Sec-WebSocket-Protocol: bearer.<accessToken>` (browsers).
  - The Edge Worker verifies the JWT, verifies clinic membership in D1, and forwards `X-Verified-Uid`, `X-Verified-Role`, `X-Verified-Token-Exp`, and `X-Verified-Clinic-Id` internally to the Durable Object (`ClinicQueueRoom`).
  - Inside `ClinicQueueRoom`, expired tokens close immediately with code `4001 TOKEN_EXPIRED` unless refreshed via `{ "type": "REAUTHENTICATE", "accessToken": "..." }`.
