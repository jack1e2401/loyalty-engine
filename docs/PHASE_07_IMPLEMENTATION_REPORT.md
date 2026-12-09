# Phase 7 — Mission Engine Implementation Report

**Scope:** Phase 7 ONLY — Mission Engine (`ORDER_COUNT`, `SPEND_TOTAL` VND-only, `CHECKIN`, `CUSTOM_EVENT_COUNT`).

## 1. Database Schema & Migrations

- **Migration:** `apps/backend/prisma/migrations/20261210_phase7_missions/migration.sql`
- **Total Prisma/MySQL tables:** **21** (19 existing Phase 1–6 tables + 2 additive Phase 7 tables):
  1. `LoyaltyEvent` (evolved backward-compatibly):
     - Extended `LoyaltyEventType` enum with `CHECKIN` and `CUSTOM_EVENT`.
     - Added `businessKey VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL` (backfilled existing rows `SET businessKey = orderId` before `NOT NULL`).
     - Made `orderId` nullable (`VARCHAR(128) NULL`), replaced `LoyaltyEvent_merchantId_type_orderId_key` with `LoyaltyEvent_merchantId_type_businessKey_key`, and kept `LoyaltyEvent_merchantId_orderId_idx`.
  2. `Mission` — merchant-scoped declarative mission campaign (`DRAFT` / `ACTIVE` / `PAUSED`), `type`, `customEventName`, `target`, `rewardPoints`, `budgetTotal`, `budgetUsed`, `[startsAt, endsAt)`, `terms`, `@@unique([merchantId, id])`.
  3. `MissionProgress` — per-customer mission state (`IN_PROGRESS` / `COMPLETED` / `WAITING_BUDGET`), `progressValue`, unique `activeGrantLedgerId` FK to `PointLedger(id)`, composite FKs to `Mission(merchantId, id)` and `Customer(merchantId, id)`, `@@unique([merchantId, missionId, customerId])`.

## 2. Core Guardrails, Lock Ordering & Integration

- Extended `RESERVED_DOMAIN_SOURCES` in `apps/backend/src/modules/loyalty/points/points.types.ts` to `new Set(["EVENT_ENGINE", "REWARD_ENGINE", "MISSION_ENGINE"])` so generic `/points/reverse` and raw point endpoints cannot bypass mission state or spoof `MISSION_ENGINE` (`M14`).
- Enforced strict MySQL 8 lock ordering: `LoyaltyProgram` → `PointWallet` → `LoyaltyMembership` → `Mission` (`ORDER BY id ASC FOR UPDATE`) → `MissionProgress` (`ORDER BY missionId ASC FOR UPDATE`).
- Enforced max **50** active missions per merchant (`409 ACTIVE_MISSION_LIMIT_EXCEEDED` on activation).
- **Tier Isolation (`M12`):** `MISSION_ENGINE` point grants are never counted toward Phase 5 `LoyaltyMembership.qualificationValue`.
- **Zero-Earn Paid Orders (`M06`):** `ORDER_PAID` with `status: "NO_OP"` (`ZERO_POINTS`) still evaluates `ORDER_COUNT` and `SPEND_TOTAL` missions and appends `missionEffects` into `LoyaltyEvent.result`.
- **Full Refund (`M07`–`M11`):** `ORDER_REFUNDED` reads `missionEffects` from the original `ORDER_PAID` event's `result` JSON (skipping legacy events without `missionEffects`), subtracts exact recorded contribution even if mission is `PAUSED` or past `endsAt`, reverses `activeGrantLedgerId` once via `reversePointsInTx` if progress drops below `target`, decrements `budgetUsed`, and allows re-completion (`M10`) with a new triggering-event key while active and within `[startsAt, endsAt)`.

## 3. Permissions, Scopes & API Endpoints

- **RBAC (`permissions.ts`):** `LOYALTY_MISSIONS_READ` (Owner + Staff), `LOYALTY_MISSIONS_WRITE` (Owner-only).
- **API Key Scopes (`api-key-scopes.ts`):** added `MISSIONS_READ` (`"missions:read"`) for `GET /api/engine/v1/customers/:customerId/missions`, and reused `EVENTS_WRITE` (`"events:write"`) for `CHECKIN` and `CUSTOM_EVENT` ingestion on `POST /api/engine/v1/events`.

### Merchant Control Plane (JWT + `requirePermission`)
- `GET /api/merchant/loyalty/missions/summary` (`LOYALTY_MISSIONS_READ`)
- `GET /api/merchant/loyalty/missions` (`LOYALTY_MISSIONS_READ`)
- `POST /api/merchant/loyalty/missions` (`LOYALTY_MISSIONS_WRITE`)
- `GET /api/merchant/loyalty/missions/:missionId` (`LOYALTY_MISSIONS_READ`)
- `PATCH /api/merchant/loyalty/missions/:missionId` (`LOYALTY_MISSIONS_WRITE`)
- `POST /api/merchant/loyalty/missions/:missionId/activate` (`LOYALTY_MISSIONS_WRITE`)
- `POST /api/merchant/loyalty/missions/:missionId/pause` (`LOYALTY_MISSIONS_WRITE`)
- `GET /api/merchant/loyalty/missions/:missionId/progress` (`LOYALTY_MISSIONS_READ`)

### Trusted Engine API (API Key + `requireScope`)
- `GET /api/engine/v1/customers/:customerId/missions` (`missions:read`)
- `POST /api/engine/v1/events` (`events:write` — extended for `CHECKIN` & `CUSTOM_EVENT`)

## 4. Verification & Quality Gates

| Gate | Command | Exit Code | Result |
|---|---|---|---|
| Typecheck | `npm run typecheck` | `0` | Passed (0 errors) |
| Lint | `npm run lint` | `0` | Passed (0 errors, 0 warnings) |
| Unit Tests | `npm test` | `0` | 69/69 passed across 19 suites (0 failed, 0 skipped) |
| MySQL Integration Tests | `npm run test:db --workspace apps/backend` | `0` | 78/78 passed across 19 suites (0 failed, 0 skipped), covering all 14 Phase 7 acceptance cases `M01`–`M14` + `Audit-1` concurrency test |
| Build | `npm run build` | `0` | Passed (`tsc -p tsconfig.json`) |

## 5. Deliverables

- `apps/backend/prisma/schema.prisma` & `apps/backend/prisma/migrations/20261210_phase7_missions/migration.sql`
- `apps/backend/src/modules/loyalty/missions/*` (`missions.types.ts`, `missions.validation.ts`, `missions.repository.ts`, `missions.engine.ts`, `missions.service.ts`, `missions.controller.ts`, `missions.routes.ts`)
- `apps/backend/src/modules/engine/events/*` (`events.types.ts`, `events.validation.ts`, `events.hash.ts`, `events.repository.ts`, `events.service.ts`) & `apps/backend/src/app.ts`
- `tests/backend/unit/modules/loyalty/missions.validation.test.ts`
- `tests/backend/integration/phase7/*` (`helpers.ts`, `missions-core.integration.test.ts`, `missions-refund-tier-concurrency.integration.test.ts`)
- `postman/mission-engine-phase7.collection.json`
- `docs/TECHNICAL_DEBT.md` (appended `MSN-TD-01`–`MSN-TD-05`)
