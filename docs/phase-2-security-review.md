# SentinelGrid CAP Phase 2 — Focused Security Review

**Review scope:** Phase 2 authentication, JWT handling, role enforcement, request validation, API hardening, audit behavior, and the disposable-database integration path.

**Review outcome:** No unresolved critical or high-severity implementation defect was identified in the reviewed Phase 2 scope. The automated checks below passed. The operational limitations in the final section remain explicit deployment requirements or accepted residual risks; this review does not claim a production penetration test.

## Controls reviewed

| Area | Review result | Evidence |
|---|---|---|
| Password storage | Pass | bcryptjs work factor 12; password values are not returned |
| bcrypt input handling | Pass | Registration and login enforce a maximum of 72 UTF-8 bytes |
| Login response | Pass | Generic 401 for unknown user, wrong password, and inactive account; dummy bcrypt comparison for unknown users |
| Registration | Pass | Strict Zod schema; role elevation rejected; database always inserts PUBLIC |
| Registration audit | Pass | User insert and registration audit event execute in one transaction |
| JWT | Pass | HS256 allowlist, 15-minute expiry, issuer, audience and subject validation; no role claim is trusted |
| Authorization | Pass | Current role and active state are loaded from PostgreSQL on every protected request |
| Account deactivation | Pass | Inactive account's previously issued token is rejected on the next protected request |
| HTTP hardening | Pass | Helmet, exact-origin CORS allowlist, 100 KB JSON limit, login and registration rate limits |
| Parser errors | Pass | Oversized body returns safe 413; malformed JSON returns safe 400 |
| Error handling | Pass | Production responses are generic and do not return stack traces or database error details |
| Secret configuration | Pass | Server startup requires at least 32 bytes and rejects documented placeholder JWT secrets |
| Seed/runtime separation | Pass | Demo seed credentials are optional for API runtime and required only by the seed command |
| Database integration | Pass | Tests ran against a disposable PostgreSQL 16/PostGIS 3.4 service database |

## Automated verification

GitHub Actions run #51:
- TypeScript typecheck — passed
- Production TypeScript build — passed
- Mocked authentication/RBAC/security tests — passed
- Existing Phase 1 Neon migration, seed and database acceptance checks — passed
- Disposable PostgreSQL/PostGIS migration — passed
- Real-database authentication integration test — passed

The integration test verified:
1. Unauthenticated protected request returns 401.
2. Public registration rejects an attempted ADMIN role.
3. Email normalization and PUBLIC account creation work against PostgreSQL.
4. Duplicate registration is rejected.
5. Wrong password is rejected.
6. Valid credentials return a 15-minute bearer JWT.
7. `GET /api/auth/me` returns the current profile.
8. PUBLIC is denied on an OPERATOR route (403).
9. Changing the database role to OPERATOR takes effect for the already-issued token.
10. Deactivating the account invalidates that token on the next request.

The integration database is a dedicated ephemeral CI service and is not the shared Neon database. Unit tests are configured separately and do not run the integration suite.

## Residual risks and deployment requirements

1. **Reverse-proxy trust:** `TRUST_PROXY_HOPS` defaults to 0. Before deployment behind a reverse proxy, determine and configure the exact trusted hop count. An incorrect value can cause rate limits to use a shared proxy address or trust spoofable forwarding headers. The correct production value has not been verified in this review.
2. **Rate-limit storage:** `express-rate-limit` currently uses its in-memory store. This is suitable for a single API process but does not provide a shared limit across multiple replicas and resets on restart. A shared store must be added before horizontal scaling.
3. **Registration enumeration:** Duplicate email registration currently returns HTTP 409. This can disclose whether an email is registered. Rate limits reduce abuse but do not eliminate enumeration. Consider a generic response if this privacy trade-off is unacceptable.
4. **Privileged provisioning:** OPERATOR and ADMIN creation is intentionally not exposed through public routes. Production provisioning must use a restricted administrative/migration credential and a documented, auditable procedure; never use the runtime application credential for privileged provisioning.
5. **Production deployment controls:** Enforce HTTPS at the hosting edge, supply a unique randomly generated JWT secret of at least 32 bytes, and set exact production CORS origins. These deployment settings have not been exercised against a production deployment.
6. **Out-of-scope capabilities:** Refresh tokens, password reset, email verification, MFA, invitations and admin user-management endpoints are not included in this phase.

## Decision

**Phase 2 implementation gate: passed.** The required automated unit, build, migration and disposable-database integration checks passed. No critical/high-severity code finding remains in the reviewed scope.

**Production readiness is conditional** on the deployment requirements above, particularly trusted-proxy configuration, secret management, HTTPS and the single-instance limitation of the current rate-limit store.
