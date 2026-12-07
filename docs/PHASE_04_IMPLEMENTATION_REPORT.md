# PHASE_04_IMPLEMENTATION_REPORT

## Status: DONE

## Repo / branch / commit / working tree

- **Repo:** `d:\.Learn\loyalty-engine`
- **Branch:** `main`
- **Base commit:** `b6387b4` (`feat(points): implement phase 3 point engine with FIFO lots, reversals, hybrid expiration, and tests`)
- **Working tree:** Chứa các thay đổi Phase 4 (chưa commit/push theo yêu cầu) và giữ nguyên 2 file untracked có sẵn (`docs/Phase1_Platform_Foundation_Report.docx`, `docs/phase2-loyalty-program-slides.html`).

## Gate Phase 1–3

- **Model / service signatures và transaction ownership thực tế:**
  - **Phase 1 (Auth & Customers):**
    - `authenticateApiKey` + `requireScope(API_KEY_SCOPE.EVENTS_WRITE)` trong `apps/backend/src/middleware/api-key-auth.ts` cung cấp `response.locals.apiKey` (`id`, `merchantId`, `keyPrefix`, `scopes`).
    - `identifyCustomerInTx(tx, merchantId, input)` được tách ra từ `customers.repository.ts` để chạy bên trong outer MySQL transaction của Event Engine, vẫn giữ nguyên `identifyCustomer` cho API Phase 1.
  - **Phase 2 (Loyalty Program & Policy Evaluator):**
    - `findActiveProgramPolicyInTx(tx, merchantId)` trong `program.repository.ts` đọc `LoyaltyProgram` + `activeVersion` (`tiers`, `earnRules`).
    - `evaluateEarnPreview(config, input, policyVersion)` trong `program.evaluator.ts` tính điểm thuần bằng `FixedDecimal` (scale 12, `ROUND_HALF_UP`). Khi chưa có active policy, Event Engine trả `409 PROGRAM_NOT_CONFIGURED` (`retryable: false`) và rollback.
    - `resolveExpiryFromPolicyVersion(version, now)` trong `points.policy-bridge.ts` dùng chung logic `NEVER -> null`, `ROLLING -> now + expiryDays`.
  - **Phase 3 (Point Engine):**
    - `executeWalletMutationInTx(tx, params)` trong `points.tx.ts`, `earnPointsInTx(tx, input, hooks)` trong `points.mutations.ts`, và `reversePointsInTx(tx, input, hooks)` trong `points.reversal.ts` được tách ra để tham gia outer transaction của Event Engine mà vẫn giữ nguyên 100% API, lock `FOR UPDATE`, sweep lot hết hạn, FIFO, debt, full reversal và retry wrappers của Phase 3.
    - Mọi lỗi deadlock/lock-wait (`P2034`, errno `1213`/`1205`) hoặc `P2002` trên `Customer` / `PointWallet` / `LoyaltyEvent` làm rollback toàn bộ outer transaction trước khi retry hoặc phân loại lại winner đã commit.
- **Baseline commands/results (trước khi sửa code Phase 4):**
  - `npm run typecheck`: PASS
  - `npm run lint`: PASS
  - `npm test`: PASS (45/45 tests, 14 suites)
  - `npm run test:db --workspace apps/backend`: PASS (22/22 tests, 7 suites trên MySQL `loyalty_engine_test`)
- **Blocker / contract differences:** Không có blocker.

## Changed files & migration

- **Schema & Migration:**
  - `apps/backend/prisma/schema.prisma`: thêm enum `LoyaltyEventType`, `LoyaltyEventStatus` và model `LoyaltyEvent` với composite FK `(merchantId, customerId) -> Customer(merchantId, id)` (`ON DELETE RESTRICT`), unique `(merchantId, eventId)` và `(merchantId, type, orderId)`.
  - `apps/backend/prisma/migrations/20261207_phase4_event_engine/migration.sql`: tạo bảng `LoyaltyEvent` với collation `utf8mb4_bin` cho `eventId` và `orderId`.
- **Shared infrastructure:**
  - `apps/backend/src/lib/http-error.ts`: thêm optional `retryable?: boolean`.
  - `apps/backend/src/middleware/error-handler.ts`: giữ `{ error }` khi `retryable === undefined`; trả `{ error, code, retryable }` khi `retryable !== undefined`.
  - `apps/backend/src/config/env.ts`: thêm `eventSupportedCurrencies` từ `EVENT_SUPPORTED_CURRENCIES` (mặc định `["VND"]`, uppercase).
  - `apps/backend/src/app.ts`: mount `POST /api/engine/v1/events` với `express.json({ limit: "16kb" })` riêng trước global `express.json()`.
- **Phase 1–3 `*InTx` helpers:**
  - `apps/backend/src/modules/engine/customers/customers.repository.ts`: export `identifyCustomerInTx`.
  - `apps/backend/src/modules/loyalty/program/program.repository.ts`: export `findActiveProgramPolicyInTx`.
  - `apps/backend/src/modules/loyalty/points/points.policy-bridge.ts`: export `resolveExpiryFromPolicyVersion`.
  - `apps/backend/src/modules/loyalty/points/points.tx.ts`: export `executeWalletMutationInTx`.
  - `apps/backend/src/modules/loyalty/points/points.mutations.ts`: export `earnPointsInTx`.
  - `apps/backend/src/modules/loyalty/points/points.reversal.ts`: export `reversePointsInTx`.
- **Phase 4 Event Engine module:**
  - `apps/backend/src/modules/engine/events/events.types.ts`
  - `apps/backend/src/modules/engine/events/events.hash.ts`
  - `apps/backend/src/modules/engine/events/events.validation.ts`
  - `apps/backend/src/modules/engine/events/events.repository.ts`
  - `apps/backend/src/modules/engine/events/events.service.ts`
  - `apps/backend/src/modules/engine/events/events.controller.ts`
  - `apps/backend/src/modules/engine/events/events.routes.ts`
- **Tests, Docs & Postman:**
  - `tests/backend/unit/modules/engine/events.validation.test.ts`
  - `tests/backend/integration/helpers/test-server.ts`
  - `tests/backend/integration/phase4/helpers.ts`
  - `tests/backend/integration/phase4/events-paid-refund.integration.test.ts`
  - `tests/backend/integration/phase4/events-concurrency-rollback.integration.test.ts`
  - `docs/TECHNICAL_DEBT.md`
  - `docs/PHASE_04_IMPLEMENTATION_REPORT.md`
  - `postman/event-engine-phase4.collection.json`

## API contract mapping & implementation decisions

- Endpoint: `POST /api/engine/v1/events`, auth API key với scope `events:write` (`API_KEY_SCOPE.EVENTS_WRITE`), body limit `16kb` (`413 PAYLOAD_TOO_LARGE`).
- Supported currencies MVP cấu hình qua `EVENT_SUPPORTED_CURRENCIES` (mặc định `["VND"]`); currency ngoài allowlist trả `400 INVALID_EVENT` (`retryable: false`).
- `occurredAt` yêu cầu ISO-8601 có timezone, chuẩn hóa UTC, reject future > 5 phút so với server `now`.
- `ORDER_PAID`:
  - Thiếu active policy -> `409 PROGRAM_NOT_CONFIGURED` (`retryable: false`), rollback, không lưu `NO_OP` hay `Customer`.
  - `totalPoints == 0` -> lưu `LoyaltyEvent` `NO_OP` (`earnedPoints: "0"`, `ledgerId: null`, `reason: "ZERO_POINTS"`), không gọi Phase 3 `earn`.
  - `totalPoints > 0` -> gọi `earnPointsInTx` với `idempotencyKey = "event:v1:earn:" + orderId`, `source = "EVENT_ENGINE"`, `referenceId = orderId`.
- `ORDER_REFUNDED`:
  - Chỉ nhận `refundType === "FULL"`; `"PARTIAL"` trả `400 PARTIAL_REFUND_UNSUPPORTED` (`retryable: false`).
  - Thiếu `ORDER_PAID` gốc -> `409 ORIGINAL_EVENT_NOT_FOUND` (`retryable: true`), không tạo `Customer`.
  - Lệch `externalCustomerId` / `currency` / `refundAmount` -> `409 REFUND_MISMATCH` (`retryable: false`).
  - `ORDER_PAID` gốc `NO_OP` -> lưu `NO_OP` (`reversedPoints: "0"`, `ledgerId: null`, `originalLedgerId: null`, `reason: "ORIGINAL_PAID_NO_OP"`).
  - `ORDER_PAID` gốc `PROCESSED` -> gọi `reversePointsInTx` với `idempotencyKey = "event:v1:reverse:" + orderId`, `source = "EVENT_ENGINE"`, `referenceId = orderId`, `reason = "ORDER_REFUNDED"`. Khi lot gốc đã expire 100%, giữ nguyên hành vi Phase 3 (tạo `REVERSE` ledger `0` điểm, `status: "PROCESSED"`, `reversedPoints: "0"`).

## Acceptance cases (E01–E20)

| ID | Status | Evidence |
|---|---|---|
| E01 | PASS | `events-paid-refund.integration.test.ts` — Paid 125,000 VND -> 12.5 điểm, đúng Customer, ledger `event:v1:earn:pos01:ORD_123`, `PROCESSED` |
| E02 | PASS | `events-concurrency-rollback.integration.test.ts` — 10 concurrent `ORDER_PAID` cho Customer mới tạo đúng 1 Customer, 10 EARN, raw balance = `100` |
| E03 | PASS | `events-paid-refund.integration.test.ts` — `totalPoints == 0` lưu `NO_OP`, không tạo `PointLedger` |
| E04 | PASS | `events-paid-refund.integration.test.ts` — Replay cùng `eventId` + payload chuẩn hóa (`125000.00`, `+07:00`) trả `200` kết quả cũ |
| E05 | PASS | `events-paid-refund.integration.test.ts` — Cùng `eventId` sửa payload trả `409 EVENT_ID_CONFLICT` (`retryable: false`), không mutation |
| E06 | PASS | `events-paid-refund.integration.test.ts` — Khác `eventId` cùng `orderId` (cả `PROCESSED` và `NO_OP`) trả `409 DUPLICATE_BUSINESS_EVENT` |
| E07 | PASS | `events-paid-refund.integration.test.ts` — Đổi policy sau commit, retry `E01`/`E03` vẫn replay kết quả ban đầu |
| E08 | PASS | `events-paid-refund.integration.test.ts` — Full refund đảo đúng `12.5` điểm của EARN gốc, không đánh giá lại policy |
| E09 | PASS | `events-paid-refund.integration.test.ts` — Refund cho Paid `NO_OP` lưu `NO_OP`, không tạo reversal ledger |
| E10 | PASS | `events-paid-refund.integration.test.ts` — Refund replay trả `200`, refund thứ hai khác `eventId` trả `409 DUPLICATE_BUSINESS_EVENT` |
| E11 | PASS | `events-paid-refund.integration.test.ts` — Partial refund trả `400 PARTIAL_REFUND_UNSUPPORTED`; mismatch amount/customer trả `409 REFUND_MISMATCH` |
| E12 | PASS | `events-paid-refund.integration.test.ts` — Refund trước Paid trả `409 ORIGINAL_EVENT_NOT_FOUND` (`retryable: true`), không tạo Customer; Paid đến sau rồi retry cùng refund `eventId` thành công |
| E13 | PASS | `events-concurrency-rollback.integration.test.ts` — Concurrent same `eventId`, concurrent diff `eventId` same order, concurrent duplicate refund đảm bảo đúng 1 business effect |
| E14 | PASS | `events-concurrency-rollback.integration.test.ts` — Inject lỗi sau point mutation trước insert journal rollback toàn bộ (Customer, Wallet, Ledger, Lot, LoyaltyEvent); retry thành công 1 lần |
| E15 | PASS | `events-paid-refund.integration.test.ts` — Retry sau commit trả stored result, không cộng thêm điểm |
| E16 | PASS | `events-paid-refund.integration.test.ts` — Missing/invalid API key `401`, thiếu scope `403`, spoof `merchantId` `400 INVALID_EVENT`, >16kb `413` |
| E17 | PASS | `events-paid-refund.integration.test.ts` — Cross-tenant isolation giữa Tenant A và B với cùng `eventId`/`orderId`/`externalCustomerId` |
| E18 | PASS | `events.validation.test.ts` + `events-paid-refund.integration.test.ts` — Reject type lạ, ID dài, amount âm/0/NaN/exponent, currency unsupported, timestamp invalid/future > 5m |
| E19 | PASS | `events-paid-refund.integration.test.ts` — Refund sau burn tạo debt (`-6`); refund sau khi lot expire 100% tạo `REVERSE` ledger `0` điểm theo Phase 3 |
| E20 | PASS | `npm run test:db --workspace apps/backend` — Toàn bộ regression Phase 1–3 và invariants `wallet.balance = SUM(ledger.amount)` / `PointLot` đạt 100% |

## Regression & build commands/results

- `npm run typecheck`: **PASS**
- `npm run lint`: **PASS** (0 errors, 0 warnings)
- `npm test`: **PASS** — 51/51 unit tests across 15 suites
- `npm run build`: **PASS**
- `npm run test:db --workspace apps/backend`: **PASS** — 30/30 integration tests across 9 suites (Phase 1, Phase 1–2 Operational Polish, Phase 2, Phase 3, Phase 4) trên MySQL `loyalty_engine_test`

## Known limitations / technical debt

Xem `docs/TECHNICAL_DEBT.md` (TD-01 đến TD-05 được hoãn ngoài phạm vi Phase 4 MVP).

## Remaining work

Không có.
