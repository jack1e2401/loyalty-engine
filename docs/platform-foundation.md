# Platform Foundation — Architecture & API Specification

This document describes the completed **Platform Foundation** (Phase 1) of `loyalty-engine`, a headless B2B SaaS Loyalty & Engagement Engine.

## 1. Architecture & Data Model

The foundation strictly uses **5 Prisma models** and **1 enum** (`AccountStatus`), isolating merchant management from merchant customer records:

1. **`User`** (`id`, `email @unique`, `phone? @unique`, `passwordHash`, `name?`, `merchantId?`, `accountStatus`)
   - Represents merchant portal accounts (Owners and Staff).
   - `User.isOwner` is **not stored** in the database; ownership is derived strictly from `Merchant.ownerId === user.id` with fail-closed consistency verification (`409 OWNER_MERCHANT_INCONSISTENT`).
2. **`RefreshSession`** (`id`, `userId`, `familyId`, `tokenHash @unique`, `expiresAt`, `revokedAt?`, `replacedById? @unique`)
   - Stores rotated HttpOnly cookie session tokens (`loyalty_engine_refresh`) with replay detection that revokes the entire `familyId`.
3. **`Merchant`** (`id`, `ownerId @unique`, `name`, `slug @unique`, `isActive`)
   - Represents a B2B tenant. Deactivating (`isActive = false`) blocks all Owner/Staff JWTs, logins, refreshes, and S2S API keys immediately without altering individual Staff statuses or revoked API keys.
4. **`MerchantApiKey`** (`id`, `merchantId`, `name`, `keyPrefix @unique`, `hashedSecret`, `scopes`, `lastUsedAt?`, `expiresAt?`, `revokedAt?`, `createdById?`)
   - Server-to-server keys use an opaque `<identifier>_<secret>` format (`<16hex>_<43char-base64url>`, 64-bit `crypto.randomBytes(8)` identifier + 256-bit `crypto.randomBytes(32)` secret with automatic identifier collision retry). No tenant or scope claims are embedded inside the key string itself; the plaintext key is returned **once** on creation and stored only via `keyPrefix` (`identifier`) + SHA-256 `hashedSecret` (with `API_KEY_PEPPER`). All tenant context (`merchantId`, `merchant.isActive`) and permissions (`scopes`) are resolved server-side from the database record on each request.
   - Valid scope constants are centralized in `apps/backend/src/lib/api-key-scopes.ts` (`API_KEY_SCOPE` / `API_KEY_SCOPES`): active Phase 1 scopes are `customers:read` and `customers:write`; reserved scopes for Phase 2+ are `transactions:read`, `transactions:earn`, `transactions:reverse`, `vouchers:read`, `vouchers:write`, `vouchers:consume`, and `events:write`.
5. **`Customer`** (`id`, `merchantId`, `externalCustomerId`, `email?`, `phone?`, `displayName?`, `metadata?`)
   - Represents an external tenant customer. `@@unique([merchantId, externalCustomerId])` enforces tenant-scoped external identity; `email` and `phone` are optional, non-unique attributes with composite indexes `(merchantId, email)` and `(merchantId, phone)`.

## 2. Authentication & Security Boundaries

| Actor / Surface | Mechanism | Header / Cookie | Notes |
| --- | --- | --- | --- |
| Platform Admin | Static secret | `X-Admin-Key: <ADMIN_API_KEY>` | Constant-time SHA-256 verification |
| Merchant Portal (Owner & Staff) | JWT Access Token + Refresh Cookie | `Authorization: Bearer <jwt>` + `Cookie: loyalty_engine_refresh=...` | Owner-only routes enforced via `requireOwner()` |
| External Server Integrations | Merchant API Key + Scopes | `X-Api-Key: <identifier_secret>` or `Authorization: Bearer <identifier_secret>` | Current scopes: `customers:read`, `customers:write` |

### HTTP Headers & Token Delivery

1. **Request Headers Accepted by the Backend**:
   - `X-Admin-Key`: Platform admin key (`ADMIN_API_KEY`) for `/api/admin/merchants/*`.
   - `Authorization: Bearer <accessToken>`: Portal JWT for `/api/auth/me` and `/api/merchant/*`.
   - `X-Api-Key: <identifier_secret>` (or `Authorization: Bearer <identifier_secret>`): Merchant S2S API key for `/api/engine/v1/customers/*`.
   - `Cookie: loyalty_engine_refresh=<token>`: Refresh token cookie sent automatically by browser/Postman on `POST /api/auth/refresh` and `POST /api/auth/logout`.
   - `Origin` *(optional browser CSRF protection)*: Checked on `POST /api/auth/login`, `/api/auth/refresh`, and `/api/auth/logout`; if present and different from `FRONTEND_ORIGIN`, rejected with `403 ORIGIN_NOT_ALLOWED`.
   - `Content-Type: application/json`: Required on JSON request bodies.

2. **Login & Refresh Response Structure**:
   - `POST /api/auth/login` and `POST /api/auth/refresh` return `{ accessToken, user }` in the JSON body (`refreshToken` is intentionally omitted from JSON) and deliver the opaque refresh token via `Set-Cookie` as an `HttpOnly` cookie named `loyalty_engine_refresh`.

### Key Security Rules
- Tenant ID (`merchantId`) is always derived from the verified JWT user or API Key—never trusted from client request query strings or payloads.
- All list endpoints use bounded pagination (`page` >= 1, `limit` 1..100, default `limit = 50`).
- Secrets (`password`, `passwordHash`, JWTs, refresh tokens, `plaintextKey`, `hashedSecret`) are never returned in list endpoints or error responses.

## 3. Endpoint Reference

Interactive OpenAPI 3.0.3 documentation is available while running the backend at `/api/docs` (raw JSON at `/api/docs.json`).

### Health
- `GET /api/health` — Liveness check (`{ status: "ok" }`)
- `GET /api/health/db` — Database readiness check (`{ status: "ok", database: "connected" }`)

### Admin (`/api/admin/merchants`, `X-Admin-Key`)
- `POST /api/admin/merchants` — Atomically creates Owner + Merchant in a single Prisma transaction.
- `GET /api/admin/merchants?page=1&limit=50` — Paginated list of merchants and owner summaries.
- `PATCH /api/admin/merchants/:id/status` — Activates or suspends a merchant (`{ isActive: boolean }`).

### Portal Auth (`/api/auth`)
- `POST /api/auth/login` — Issues `accessToken` JSON and sets `loyalty_engine_refresh` HttpOnly cookie.
- `POST /api/auth/refresh` — Rotates refresh cookie and issues a fresh `accessToken`.
- `POST /api/auth/logout` — Revokes refresh token family and clears cookie (`204`).
- `GET /api/auth/me` — Returns current user with `isOwner`, `merchantId`, `merchantIsActive`.

### Merchant Management (`/api/merchant`, `Bearer <jwt>`)
- `GET /api/merchant/me` — Active merchant profile (Owner & Staff).
- `GET /api/merchant/users?page=1&limit=50` — Paginated merchant users (Owner & Staff).
- `POST /api/merchant/users` — Creates a Staff user (**Owner only**).
- `PATCH /api/merchant/users/:id/status` — Sets Staff `accountStatus` (`ACTIVE` | `SUSPENDED`, **Owner only**, cannot target self or owner).
- `GET /api/merchant/api-keys?page=1&limit=50` — Paginated API key summaries (**Owner only**, omits secrets).
- `POST /api/merchant/api-keys` — Creates an API key and returns `plaintextKey` once (**Owner only**).
- `DELETE /api/merchant/api-keys/:id` — Revokes an API key immediately (**Owner only**).

### Engine Customers (`/api/engine/v1/customers`, API Key)
- `POST /api/engine/v1/customers/identify` (`customers:write`) — Idempotent, concurrency-safe upsert keyed by `(merchantId, externalCustomerId)`. Omitted optional fields (`email`, `phone`, `displayName`, `metadata`) preserve existing stored values.
- `GET /api/engine/v1/customers?externalCustomerId=&email=&phone=&page=1&limit=50` (`customers:read`) — Paginated tenant-scoped search.
- `GET /api/engine/v1/customers/:id` (`customers:read`) — Tenant-scoped customer lookup (`404 CUSTOMER_NOT_FOUND` for another merchant's ID).

## 4. Standard Error Contract

All error responses use a uniform JSON envelope:

```json
{
  "error": "ERROR_CODE"
}
```

Common codes:
- `400`: `INVALID_INPUT`
- `401`: `UNAUTHORIZED`, `INVALID_CREDENTIALS`, `INVALID_REFRESH_TOKEN`, `ADMIN_KEY_REQUIRED`, `INVALID_ADMIN_KEY`, `API_KEY_REQUIRED`, `INVALID_API_KEY`, `API_KEY_REVOKED`, `API_KEY_EXPIRED`
- `403`: `OWNER_REQUIRED`, `MERCHANT_REQUIRED`, `ACCOUNT_SUSPENDED`, `MERCHANT_NOT_ACTIVE`, `CANNOT_MODIFY_OWNER_STATUS`, `INSUFFICIENT_SCOPE`, `ORIGIN_NOT_ALLOWED`
- `404`: `NOT_FOUND`, `MERCHANT_NOT_FOUND`, `USER_NOT_FOUND`, `API_KEY_NOT_FOUND`, `CUSTOMER_NOT_FOUND`
- `409`: `EMAIL_TAKEN`, `PHONE_TAKEN`, `MERCHANT_SLUG_TAKEN`, `OWNER_MERCHANT_INCONSISTENT`
- `413`: `PAYLOAD_TOO_LARGE`
- `503`: `ADMIN_API_NOT_CONFIGURED`
- `500`: `INTERNAL_ERROR`
