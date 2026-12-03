# Loyalty Engine — Headless B2B SaaS Platform

Multi-tenant API-first **Loyalty & Engagement Engine** built with TypeScript, Express, Prisma 7, and MySQL.

## Prerequisites

- **Node.js** >= 22.12
- **MySQL** 8.x / MariaDB running locally

## Quick Start (Development)

1. Install dependencies:
   ```bash
   npm install
   ```

2. Configure backend environment (`apps/backend/.env`):
   ```bash
   cp apps/backend/.env.example apps/backend/.env
   ```
   Edit `apps/backend/.env` with your local MySQL credentials and strong secrets (`JWT_SECRET` >= 32 bytes, `ADMIN_API_KEY`, `API_KEY_PEPPER`, and `TEST_DATABASE_URL` ending with `_test`).

3. Create the development database and push the Prisma schema:
   ```sql
   CREATE DATABASE IF NOT EXISTS loyalty_engine CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   ```
   ```bash
   npm run db:generate --workspace apps/backend
   npm run db:push --workspace apps/backend
   ```

4. Start the backend server:
   ```bash
   npm run dev
   ```
   - Health check: `http://localhost:3001/api/health`
   - Swagger UI: `http://localhost:3001/api/docs`

## Verification & Testing

Run all quality gates from the repository root:

```bash
npm run typecheck
npm run lint
npm test
npm run test:db --workspace apps/backend
npm run build
```

> **Note on `test:db`**: Integration tests run against a real MySQL database configured via `TEST_DATABASE_URL` (defaults to `mysql://root:123456@127.0.0.1:3306/loyalty_engine_test`) and refuse to run unless the database name ends with `_test`.

## Postman Manual Acceptance

Import both files from `postman/`:
- `postman/platform-foundation.collection.json`
- `postman/local.environment.json`

Update `adminKey` in the imported environment to match `ADMIN_API_KEY` in `apps/backend/.env` (keep collection-level **Authorization** set to `No Auth`, as headers are managed per request), then run folders `01` through `09` sequentially (or via Collection Runner).

To re-run the collection cleanly from scratch, reset the dev database first:
```bash
npm exec --workspace apps/backend -- prisma db push --config prisma7.config.ts --force-reset
```

## Documentation

- [Platform Foundation Architecture & API Spec](docs/platform-foundation.md)
- [Platform Foundation Acceptance Test Report](docs/platform-foundation-test-report.md)
