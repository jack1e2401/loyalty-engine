# Phase 5 Implementation Report — Tier Engine MVP

**Status:** DONE  
**Repository:** `loyalty-engine` (branch `main`, base commit `12e35b7`)  
**Date:** 2026-12-08  
**Prisma Schema Count:** 15 models (14 baseline + `LoyaltyTierHistory`)

---

## 1. Confirmed Decisions & Guardrails Implemented

| ID | Decision / Guardrail | Implementation |
|---|---|---|
| D01 | `POINTS` / `SPEND` / `NONE` | `computeOrderPaidQualificationDelta` in `tiers.math.ts`: `POINTS` sums selected post-cap `BASE`/`TIER_BONUS`/`CONDITIONAL_BONUS`; `SPEND` uses VND paid amount (rejects non-VND with `400 UNSUPPORTED_QUALIFICATION_CURRENCY`); `NONE` keeps `qualification=0` and `tierId=null`. |
| D02 | Real-time Upgrade & Downgrade | `resolveTierForQualification` picks highest `threshold <= qualificationValue`. Event Engine evaluates earn using pre-event tier, then updates qualification and tier atomically. `ORDER_REFUNDED` reverses stored `qualification.delta` in same season. |
| D03 | Soft Reset by Rank Mapping | `executeSeasonResetInTx` maps each membership via active `seasonResetMapping`, sets `qualificationValue` to target tier's threshold in next policy, writes `SEASON_RESET` history (including same-code resets), leaves `PointWallet`/`PointLedger`/`PointLot` untouched. |
| D04 | Hybrid Policy Activation | Non-seasonal `applyPending` recalculates tiers from preserved `qualificationValue` and writes `POLICY_APPLIED` history only when tier `code` changes. Seasonal `savePending` validates reset mapping targets against `pendingConfig.tiers` (`409 INVALID_SEASON_RESET_MAPPING`) and activates atomically at reset. |
| D05 | Append-Only Tier History | Added `LoyaltyTierHistory` (15th model) with `ORDER_PAID`, `ORDER_REFUNDED`, `POLICY_APPLIED`, `SEASON_RESET`. `LoyaltyEvent` is persisted before `LoyaltyTierHistory` in the same transaction. |
| Lock Order | MySQL 8 Concurrency Safety | Strict lock order `LoyaltyProgram` (`FOR SHARE` normally, `FOR UPDATE` when season due / `applyPending` / `seasonalReset`) → `PointWallet` (`FOR UPDATE`) → `LoyaltyMembership` (`FOR UPDATE`). `FOR SHARE` on `LoyaltyProgram` is acquired before any `REPEATABLE READ` snapshot read in `events.service.ts` and `identifyCustomerInTx`. |
| Domain Guard | Protect `EVENT_ENGINE` Ledgers | `RESERVED_DOMAIN_SOURCES = new Set(["EVENT_ENGINE"])`: generic `/points/reverse` (Engine API & Control Plane) rejects `EVENT_ENGINE` ledgers with `409 DOMAIN_OWNED_LEDGER`; raw `/points/earn`, `/points/burn`, `/points/adjust`, `/points/reverse` reject spoofing `EVENT_ENGINE`. |

---

## 2. Schema & Migration Diff

- **Migration:** `apps/backend/prisma/migrations/20261208_phase5_tier_engine/migration.sql` (additive only; no destructive reset or automatic historical backfill).
- **`LoyaltyProgram`:** added `currentSeasonNumber Int?`, `seasonStartedAt DateTime?`, `nextResetAt DateTime?`, and `@@index([nextResetAt])`.
- **`LoyaltyMembership`:** added `qualificationValue Decimal @default(0) @db.Decimal(38, 12)`, `tierChangedAt DateTime?`.
- **`LoyaltyTierHistory` (new model, 15th):** `id`, `membershipId`, `previousTierId?`, `newTierId?`, `qualificationBefore`, `qualificationAfter`, `seasonNumber?`, `previousSeasonNumber?`, `reason` (`ORDER_PAID` | `ORDER_REFUNDED` | `POLICY_APPLIED` | `SEASON_RESET`), `eventId?` (FK to `LoyaltyEvent.id`), `createdAt`.

---

## 3. Changed & Added Files

### Added
- `apps/backend/prisma/migrations/20261208_phase5_tier_engine/migration.sql`
- `apps/backend/src/modules/loyalty/tiers/tiers.types.ts`
- `apps/backend/src/modules/loyalty/tiers/tiers.math.ts`
- `apps/backend/src/modules/loyalty/tiers/tiers.locks.ts`
- `apps/backend/src/modules/loyalty/tiers/tiers.reset.ts`
- `apps/backend/src/modules/loyalty/tiers/tiers.qualification.ts`
- `apps/backend/src/modules/loyalty/tiers/tiers.queries.ts`
- `apps/backend/src/modules/loyalty/tiers/tiers.service.ts` (facade re-export)
- `apps/backend/src/modules/loyalty/tiers/tiers.scheduler.ts`
- `tests/backend/unit/modules/tiers-math.test.ts`
- `tests/backend/unit/modules/tiers-queries-validation.test.ts`
- `tests/backend/integration/phase5/helpers.ts`
- `tests/backend/integration/phase5/tiers-qualification-refund.integration.test.ts`
- `tests/backend/integration/phase5/tiers-season-policy-reads.integration.test.ts`
- `tests/backend/integration/phase5/tiers-concurrency-rollback.integration.test.ts`
- `tests/backend/integration/phase5/tiers-operational-polish.integration.test.ts`
- `postman/tier-engine-phase5.collection.json`
- `docs/PHASE_05_IMPLEMENTATION_REPORT.md`

### Modified
- `apps/backend/prisma/schema.prisma`
- `apps/backend/src/app.ts` (mounted `GET /api/merchant/loyalty/customers/:customerId/membership` and `GET /api/merchant/loyalty/tier-history`)
- `apps/backend/src/config/env.ts`
- `apps/backend/src/server.ts`
- `apps/backend/src/modules/loyalty/program/program.repository.ts`
- `apps/backend/src/modules/loyalty/memberships/memberships.routes.ts`
- `apps/backend/src/modules/loyalty/points/points.types.ts`
- `apps/backend/src/modules/loyalty/points/points.reversal.ts`
- `apps/backend/src/modules/loyalty/points/points.controller.ts`
- `apps/backend/src/modules/engine/program/program.routes.ts`
- `apps/backend/src/modules/engine/customers/customers.repository.ts`
- `apps/backend/src/modules/engine/events/events.types.ts`
- `apps/backend/src/modules/engine/events/events.service.ts`
- `tests/backend/integration/helpers/test-server.ts`
- `tests/backend/integration/phase4/operational-polish-3-4.integration.test.ts`
- `docs/TECHNICAL_DEBT.md`

---

## 4. Verification Results (All 5 Quality Gates)

| Gate | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | PASS (exit 0) |
| Lint | `npm run lint` | PASS (exit 0, 0 errors, 0 warnings) |
| Unit Tests | `npm test` | PASS — 59/59 tests across 17 suites |
| MySQL Integration Tests | `npm run test:db --workspace apps/backend` | PASS — 44/44 tests across 14 suites (`loyalty_engine_test`) |
| Build | `npm run build` | PASS (exit 0) |

All 28 Phase 5 acceptance groups (T01–T28) are covered across unit tests (`tiers-math.test.ts`) and real MySQL integration tests (`tests/backend/integration/phase5/*.integration.test.ts` + Phase 1–4 regression suites).

---

## 5. Known Limitations & Technical Debt

Appended `TIER-TD-01` through `TIER-TD-08` to `docs/TECHNICAL_DEBT.md` while preserving `TD-01`–`TD-05`.
- Processing-time season allocation; no event-time retroactive recalculation.
- Only `ORDER_PAID` / `ORDER_REFUNDED` affect qualification in MVP; `MISSION` / `MINIGAME` / `REFERRAL` / `MANUAL_ADJUSTMENT` are deferred to later phases.
- `SPEND` mode is locked to `VND` in MVP.
- Legacy `ORDER_PAID` events without `result.qualification` are rejected on refund with `409 LEGACY_EVENT_MISSING_QUALIFICATION` rather than guessed.
