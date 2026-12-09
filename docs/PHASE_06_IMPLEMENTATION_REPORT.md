# Phase 6 — Rewards & Voucher Engine Implementation Report

**Branch:** `main` (built on top of `96ab155`)  
**Scope:** Phase 6 ONLY — Rewards & Voucher Engine (Native + Deterministic Mock External Provider, POS Validate/Redeem, Admin Cancel, Recovery Worker/Scheduler).

## 1. Database Schema & Migrations

- **Migration:** `apps/backend/prisma/migrations/20261209_phase6_rewards_vouchers/migration.sql`
- **Total Prisma/MySQL tables:** **19** (15 existing Phase 1–5 tables + 4 additive Phase 6 tables):
  1. `Reward` — merchant-scoped reward catalog (`FIXED_AMOUNT` / `PERCENTAGE`, `minOrderAmount`, `maxDiscountAmount` nullable, `validityDays`, `stockTotal` nullable, `issuedCount`, `providerKey`, `externalOfferId`, `ACTIVE` / `INACTIVE`).
  2. `RewardRedemption` — durable exchange record with `@@unique([merchantId, idempotencyKey])`, unique `externalOperationId`, unique `burnLedgerId`, unique `reverseLedgerId`, immutable snapshots of reward cost/terms/POS rules, and CAS lease fields (`attemptCount`, `leaseUntil`).
  3. `Voucher` — issued voucher instance (`ISSUED` / `USED` / `CANCELLED` / `EXPIRED`), unique `(providerKey, providerVoucherId)`, unique `(merchantId, code)`, immutable terms & POS fields, order consumption metadata, and cancellation audit (`cancelledAt`, `cancelReason`, `cancelReverseLedgerId`).
  4. `VoucherProviderOperation` — durable CAS-coordinated external `REDEEM` / `CANCEL` operation state (`PENDING` / `COMPLETED` / `FAILED` / `MANUAL_REVIEW`) preventing parallel consume/cancel conflicts and enabling crash recovery.

## 2. Core Guardrails & Reuse

- Extended `RESERVED_DOMAIN_SOURCES` in `apps/backend/src/modules/loyalty/points/points.types.ts` to `new Set(["EVENT_ENGINE", "REWARD_ENGINE"])`.
- Exported `burnPointsInTx` (`points.mutations.ts`) and `reversePointLedgerInTx` (`points.reversal.ts`) and reused `FixedDecimal`, `withTransactionRetry`, and `canonicalHash`.
- Zero network/provider calls inside DB transactions; external provider calls execute outside transactions using 2-phase Tx A → Provider → Tx B + CAS lease (`ProviderRecoveryScheduler`).

## 3. API Endpoints

### Merchant Control Plane (JWT + `requirePermission`)
- `GET /api/merchant/loyalty/rewards` (`LOYALTY_REWARDS_READ`)
- `POST /api/merchant/loyalty/rewards` (`LOYALTY_REWARDS_WRITE`, Owner-only)
- `GET /api/merchant/loyalty/rewards/:rewardId` (`LOYALTY_REWARDS_READ`)
- `PATCH /api/merchant/loyalty/rewards/:rewardId` (`LOYALTY_REWARDS_WRITE`, Owner-only)
- `GET /api/merchant/loyalty/redemptions` (`LOYALTY_VOUCHERS_READ`)
- `GET /api/merchant/loyalty/redemptions/:redemptionId` (`LOYALTY_VOUCHERS_READ`)
- `POST /api/merchant/loyalty/redemptions/recovery/run` (`LOYALTY_REWARDS_WRITE`, Owner-only)
- `GET /api/merchant/loyalty/vouchers` (`LOYALTY_VOUCHERS_READ`)
- `GET /api/merchant/loyalty/vouchers/:voucherId` (`LOYALTY_VOUCHERS_READ`)
- `POST /api/merchant/loyalty/vouchers/:voucherId/cancel` (`LOYALTY_VOUCHERS_CANCEL`, Owner-only)

### Trusted Engine API (API Key + `requireScope`)
- `GET /api/engine/v1/rewards` (`rewards:read`)
- `POST /api/engine/v1/rewards/:rewardId/redeem` (`vouchers:write`, `Idempotency-Key` required)
- `GET /api/engine/v1/redemptions/:redemptionId` (`vouchers:read`)
- `GET /api/engine/v1/customers/:customerId/vouchers` (`vouchers:read`)
- `POST /api/engine/v1/vouchers/validate` (`vouchers:read`)
- `POST /api/engine/v1/vouchers/redeem` (`vouchers:consume`, `Idempotency-Key` required)

## 4. Verification & Quality Gates

| Gate | Command | Exit Code | Result |
|---|---|---|---|
| Typecheck | `npm run typecheck` | `0` | Passed (0 errors) |
| Lint | `npm run lint` | `0` | Passed (0 errors, 0 warnings) |
| Unit Tests | `npm test` | `0` | 65/65 passed across 18 suites (0 failed, 0 skipped) |
| MySQL Integration Tests | `npm run test:db --workspace apps/backend` | `0` | 65/65 passed across 17 suites (0 failed, 0 skipped), covering all 18 Phase 6 acceptance cases `R01–R18` + 3 audit regression tests |
| Build | `npm run build` | `0` | Passed (`tsc -p tsconfig.json`) |

## 5. Deliverables

- `apps/backend/prisma/schema.prisma` & `apps/backend/prisma/migrations/20261209_phase6_rewards_vouchers/migration.sql`
- `apps/backend/src/modules/loyalty/rewards/*` (`rewards.types.ts`, `rewards.validation.ts`, `rewards.provider.ts`, `rewards.repository.ts`, `rewards.exchange.ts`, `rewards.vouchers.ts`, `rewards.recovery.ts`, `rewards.scheduler.ts`, `rewards.controller.ts`, `rewards.routes.ts`)
- `tests/backend/unit/modules/loyalty/rewards.validation-provider.test.ts`
- `tests/backend/integration/phase6/*` (`helpers.ts`, `rewards-native-exchange.integration.test.ts`, `rewards-vouchers-cancel.integration.test.ts`, `rewards-external-recovery.integration.test.ts`)
- `postman/rewards-voucher-phase6.collection.json`
- `docs/TECHNICAL_DEBT.md` (appended `RWD-TD-01`–`RWD-TD-05`)
