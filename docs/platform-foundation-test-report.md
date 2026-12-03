# Platform Foundation — Acceptance Test Report

## 1. Automated Verification Summary

Executed against real MySQL (`loyalty_engine_test`) with no mocked databases and zero skipped cases:

| Gate Command | Result | Details |
| --- | --- | --- |
| `npm run typecheck` | Pass | Strict TypeScript check (`tsc --noEmit`) |
| `npm run lint` | Pass | ESLint across `apps` and `tests` (0 errors, 0 warnings) |
| `npm test` | Pass | **26/26** unit tests across **11** suites (0 failed, 0 skipped) |
| `npm run test:db --workspace apps/backend` | Pass | **10/10** MySQL integration blocks covering **46/46** scenarios (A01–G06 + Health/Errors) |
| `npm run build` | Pass | Production TypeScript compilation (`tsc -p tsconfig.json`) |

## 2. Acceptance Checklist Coverage (46/46 Verified via Automated MySQL Integration Suite)

| Group | Cases | Status | Integration Test Block (`tests/backend/integration/phase1-acceptance.integration.test.ts`) |
| --- | --- | --- | --- |
| Platform Health & Standard Errors | Health, DB health, `404 NOT_FOUND` | Pass | `Health & Standard Errors` |
| **A. Merchant Onboarding** | A01–A05 (5/5) | Pass | `A01-A05. Merchant Onboarding` (includes mid-tx rollback verification) |
| **B. Authentication & Session** | B01–B07 (7/7) | Pass | `B01-B07. Authentication & Session` (includes expired/tampered JWT & refresh replay revocation) |
| **C. Merchant User Management** | C01–C07 (7/7) | Pass | `C01-C07. Merchant User Management` + `C07 (fail-closed)` |
| **D. API Key Management** | D01–D07 (7/7) | Pass | `D01-D07. API Key Management` (Owner-only `GET`/`POST`/`DELETE`, Bearer & `X-Api-Key`, expiry, revoke) |
| **E. Customer Synchronization** | E01–E08 (8/8) | Pass | `E01-E07. Customer Synchronization` + `E08. Concurrency` (20 parallel `identify` calls -> 1 row, 0 errors) |
| **F. Multi-tenant Isolation** | F01–F06 (6/6) | Pass | `F01-F06. Multi-tenant Isolation` (MAKO vs NOVA cross-tenant reads, mutations, and `merchantId` spoofing) |
| **G. Merchant Lifecycle** | G01–G06 (6/6) | Pass | `G01-G06. Merchant Lifecycle` (Merchant suspension, B unaffected, reactivation preserves prior suspended staff & revoked keys) |

## 3. Defects Discovered & Fixed During Acceptance

1. **Prisma 7 MariaDB `P2002` constraint target extraction (`apps/backend/src/lib/request-params.ts`)**:
   - `@prisma/adapter-mariadb` places unique constraint index names inside `meta.driverAdapterError.cause.constraint.index` rather than `meta.target`, which previously caused slug/phone unique conflicts during merchant provisioning to report `EMAIL_TAKEN`. Fixed `getUniqueConstraintTarget` to parse adapter constraint fields/index cleanly so duplicate slugs return `409 MERCHANT_SLUG_TAKEN`.
2. **List endpoint pagination & 404 envelope consistency**:
   - Added bounded `page`/`limit` pagination (`default=50`, `max=100`) and `pagination` metadata to `/api/admin/merchants`, `/api/merchant/users`, `/api/merchant/api-keys`, and `/api/engine/v1/customers`.
   - Standardized unmatched route 404 responses from `"Not found"` to `"NOT_FOUND"`.
3. **20-request concurrency resilience (`apps/backend/src/modules/engine/customers/customers.repository.ts`)**:
   - Raised concurrent upsert retry limit to 10 attempts for `P2002`/`P2034` and verified with 20 simultaneous `identify` calls against MySQL.
4. **API Key hardening & scope centralization (`api-keys.crypto.ts`, `api-keys.service.ts`, `apps/backend/src/lib/api-key-scopes.ts`)**:
   - Simplified key format to `<identifier>_<secret>` (`16 hex` 64-bit `crypto.randomBytes(8)` identifier + `_` + `256-bit` `crypto.randomBytes(32)` base64url secret), removed `loy_live_`/`loy_test_` and `mode`, added `P2002` collision retry (`retryOnKeyIdentifierCollision`), and centralized all `API_KEY_SCOPE` constants across routes, middleware, validation, Swagger, and tests.

## 4. Manual Acceptance & Phase Sign-Off

- **Interactive Postman Suite (`postman/platform-foundation.collection.json` + `postman/local.environment.json`)**: Executed folders `01` through `09` against the local dev server (`npm run dev` + MySQL `loyalty_engine`) and verified cleanly.
- **Status**: **Platform Foundation (Phase 1) Signed Off** — ready to design and implement **Phase 2: Loyalty Program**.
