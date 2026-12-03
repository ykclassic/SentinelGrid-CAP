# Phase 2 — Authentication, RBAC and Security Specification

## Approved decisions
- Access sessions use signed JWTs with a 15-minute lifetime.
- No refresh-token mechanism is included in Phase 2. Clients must authenticate again after expiry.
- Public self-registration always creates the PUBLIC role.
- OPERATOR and ADMIN identities are provisioned only through controlled administrative/database procedures. No public role assignment or public privileged-user creation endpoint exists.

## Architecture
- Express application with explicit route mounting and centralized error handling.
- bcryptjs password hashing, work factor 12 (consistent with Phase 1 demo seeding).
- HS256 JWTs with a cryptographically random secret of at least 32 bytes, explicit issuer/audience, subject=user UUID, issued-at and expiry claims.
- JWT carries identity only. Authorization loads the user's current role and active state from PostgreSQL on each protected request; token role claims are not trusted.
- Parameterized PostgreSQL queries only.
- Zod validation at HTTP boundaries.
- Helmet, exact-origin CORS allowlist, bounded JSON bodies and rate limits on authentication endpoints.
- Authentication audit events omit passwords, hashes, tokens and raw credential payloads.

## API
| Method | Path | Access | Behavior |
|---|---|---|---|
| POST | /api/auth/register | Public | Create PUBLIC user only |
| POST | /api/auth/login | Public | Verify credentials and issue 15-minute JWT |
| GET | /api/auth/me | Authenticated | Return current account profile |

## Authorization contract
- Missing, malformed, expired, invalid-signature, inactive-account or deleted-user credentials: 401.
- Authenticated identity without required current database role: 403.
- PUBLIC registration ignores/rejects role elevation; role is set server-side to PUBLIC.
- ADMIN and OPERATOR provisioning remains outside public API scope.

## Security controls
- Password length: 12–72 UTF-8 bytes to respect bcrypt's input limit.
- Email: trim and lowercase before lookup/insert.
- Login failure response is generic; compare against a fixed dummy bcrypt hash when the account does not exist.
- Login and registration have separate IP-based rate limits.
- CORS uses configured exact origins; requests without an Origin header remain usable for non-browser clients.
- Production error responses never include stack traces or raw database errors.
- No secrets are committed. JWT secret is supplied by runtime environment and validated at server startup.
- Audit events record successful/failed authentication without recording credentials.

## Verification gate
1. Typecheck and production build pass.
2. Unauthenticated protected request returns 401.
3. PUBLIC identity on OPERATOR-protected route returns 403.
4. Valid OPERATOR login returns a verifiable signed JWT with 15-minute expiry.
5. Invalid password, malformed/expired/tampered JWT and inactive/deleted user are rejected.
6. Public registration cannot create OPERATOR or ADMIN accounts.
7. CORS, body-size and rate-limit behavior is tested.
8. Logs and API error responses contain no password, token, hash or stack trace.

## Deliberate exclusions
Refresh tokens, password reset, email verification, MFA, account invitation workflows and ADMIN user-management endpoints are not in Phase 2. They require separate product/security decisions.
