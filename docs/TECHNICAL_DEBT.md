# Technical debt — Event Engine

**Trạng thái:** deferred theo yêu cầu cuối của user ngày 07/12/2026. Không implement trong Phase 4. Chỉ xem xét khi có yêu cầu thực tế; ưu tiên trước pilot production nếu rủi ro tương ứng tồn tại.

| ID | Backlog | Hạn chế MVP | Khi nào mở lại |
|---|---|---|---|
| TD-01 | Advanced two-layer idempotency | Unique business vẫn bảo vệ điểm; Event ID mới cùng order trả conflict, không lưu alias; không tự dedup xuyên nguồn | Vendor thường gửi nhiều event ID cho cùng order hoặc nhiều adapter báo cùng giao dịch |
| TD-02 | Policy versioning & full snapshot | Processing-time policy, chỉ lưu input/result tối thiểu; không tái dựng toàn bộ rule lịch sử | POS offline/backfill cần tính theo thời điểm mua; audit policy chi tiết |
| TD-03 | Out-of-order & partial refunds | Refund trước Paid phải retry; nếu upstream bỏ retry, điểm có thể còn sau refund; partial unsupported | Pilot với delivery sai thứ tự hoặc refund từng phần |
| TD-04 | Automated recovery & reconciliation | Atomic DB transaction + client retry; không tự tìm event bị mất hoặc refund chưa gửi lại | Cần tự phục hồi lỗi integration, reconciliation hoặc SLA cao |
| TD-05 | Advanced integration security | Tenant-level trusted API key; không cô lập source trong cùng tenant; chưa webhook signature/rate limit chuyên biệt | Nhiều integrations có mức trust khác nhau, exposed vendor webhooks, abuse/load thực tế |

## Các mục không phải technical debt được phép bỏ

- Tenant isolation, API key authentication và scope.
- Stable business key, unique constraints, không duplicate credit/reversal.
- Atomicity của event + point mutation, replay kết quả đã commit (kể cả no-op).
- Full refund verification, không xử lý partial thành full.
- Invariants Phase 3 và regression test.

Không đánh đồng deferred với được phép phá dữ liệu. Những phần trên vẫn là acceptance bắt buộc của MVP. Không claim production-ready với các limitation chưa xử lý. Không mở Phase 5–7 trong đợt này.

---

# Technical debt — Phase 5 (Tier Engine MVP)

| ID | Deferred item | Trigger for revisit |
|---|---|---|
| TIER-TD-01 | Dedicated Qualification Ledger / full replay | Need independent audit, reconciliation, or multiple sources outside order events |
| TIER-TD-02 | Separate Season history / detailed season analytics | Merchant needs season-by-season reporting beyond `LoyaltyTierHistory` |
| TIER-TD-03 | Large tenant reset batching and narrower locking | Measured contention, transaction timeout, or large membership cardinality |
| TIER-TD-04 | Additional qualification sources (`MISSION`, `MINIGAME`, `REFERRAL`, `MANUAL_ADJUSTMENT`, classified raw earn) | Implement respective domains and source-aware idempotent effects |
| TIER-TD-05 | Multiple currencies / FX / program currency configuration | Real deployment requires non-VND `SPEND` or currency changes |
| TIER-TD-06 | Grace period, tier retention, conditional downgrade, combined modes, percentage reset | Explicit business request beyond agreed five decisions |
| TIER-TD-07 | Historical data backfill / prior-season correction | Existing program data requires migration beyond approved cutover |
| TIER-TD-08 | Member Portal / Dashboard visualizations, leaderboard, season rewards | Later phases (Phase 8+) |

## Known limitations of Phase 5 MVP

- Processing-time season allocation: offline `ORDER_PAID` delivered after reset counts in current season. No event-time replay or historical corrections.
- Refund after reset does not remove soft-reset carry-over benefits; wallet reversal still applies.
- Only Event Engine orders (`ORDER_PAID` / `ORDER_REFUNDED`) affect qualification; unimplemented source enum values have no effect. Raw Point API stays independent (and `RESERVED_DOMAIN_SOURCES` blocks generic `/points/reverse` bypass of `EVENT_ENGINE` ledgers with `409 DOMAIN_OWNED_LEDGER`).
- `LoyaltyTierHistory` is a transition audit (plus every `SEASON_RESET`), not a ledger of every qualification change; `LoyaltyEvent.result.qualification` stores per-order contribution.
- Season reset runs in one transaction per due program; batching/queueing is deferred.


---

# Technical debt — Phase 6 (Rewards & Voucher Engine MVP)

| ID | Deferred item | Trigger for revisit |
|---|---|---|
| RWD-TD-01 | Real external / Community voucher provider adapter | When Core Community or 3rd-party voucher provider APIs are integrated |
| RWD-TD-02 | Member-authenticated JWT endpoints (`/api/member/...`) | Phase 8 (Member Portal & Member JWT authentication) |
| RWD-TD-03 | Checkout reservation / hold before `POST /vouchers/redeem` | When POS/commerce requires soft-hold during multi-step checkout |
| RWD-TD-04 | Voucher expiry sweep job (`ISSUED` -> `EXPIRED` status projection) | When reporting/analytics needs materialized `EXPIRED` rows without relying on `expiresAt` checks |
| RWD-TD-05 | Reward edit audit log table | When compliance requires full historical diff of merchant reward edits |


---

# Technical debt — Phase 7 (Mission Engine MVP)

| ID | Deferred item | Trigger for revisit |
|---|---|---|
| MSN-TD-01 | Merchant-configured timezone for daily `CHECKIN` boundary | Currently uses UTC date (`YYYY-MM-DD` of processing time); revisit when merchants in non-UTC timezones require local-midnight check-in resets |
| MSN-TD-02 | Background fanout for `WAITING_BUDGET` grants after `budgetTotal` increase | Currently retries on the customer's next qualifying event while mission is `ACTIVE` and within `[startsAt, endsAt)`; revisit if merchants expect automatic retroactive payout upon budget top-up |
| MSN-TD-03 | Member-authenticated mission endpoints (`/api/member/...`) | Phase 8 (Member Portal & Member JWT authentication) |
| MSN-TD-04 | Custom event & check-in reversal semantics | Unsupported in MVP (only `ORDER_PAID` -> `ORDER_REFUNDED` reverses mission progress/grants); revisit if upstream systems require compensating events for non-order actions |
| MSN-TD-05 | Tier qualification inclusion for `MISSION_ENGINE` grants | Excluded by default (`M12`); revisit if a merchant policy explicitly opts mission rewards into tier qualification |
