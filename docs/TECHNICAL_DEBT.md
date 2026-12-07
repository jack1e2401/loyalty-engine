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
