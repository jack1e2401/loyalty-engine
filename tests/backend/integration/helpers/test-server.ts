import { execFileSync } from "node:child_process";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPool } from "mariadb";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "../../../..");
const backendRoot = resolve(repoRoot, "apps/backend");
const prismaCliPath = resolve(repoRoot, "node_modules/prisma/build/index.js");

export const TEST_ADMIN_KEY = "test-admin-key-1234567890-abcdef";
export const TEST_JWT_SECRET = "test-jwt-secret-at-least-32-bytes-long";
export const TEST_API_KEY_PEPPER = "test-api-key-pepper-secret";
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "mysql://root:123456@127.0.0.1:3306/loyalty_engine_test";

export type TestContext = {
  baseUrl: string;
  prisma: (typeof import("../../../../apps/backend/src/lib/prisma.js"))["prisma"];
  resetDatabase: () => Promise<void>;
  close: () => Promise<void>;
};

export interface JsonResponse<T = Record<string, unknown>> {
  status: number;
  body: T | null;
  setCookies: string[];
}

function assertDedicatedTestDatabase(databaseUrl: string): {
  host: string;
  port: number;
  user: string;
  password: string;
  dbName: string;
} {
  const url = new URL(databaseUrl);
  const dbName = decodeURIComponent(url.pathname.slice(1));
  if (!dbName.endsWith("_test")) {
    throw new Error(`Refusing to run integration tests against non-test database: ${dbName}`);
  }
  return {
    host: url.hostname === "[::1]" ? "::1" : url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    dbName,
  };
}

async function ensureTestSchema(): Promise<void> {
  const conn = assertDedicatedTestDatabase(TEST_DATABASE_URL);
  const pool = createPool({
    host: conn.host,
    port: conn.port,
    user: conn.user,
    password: conn.password,
    allowPublicKeyRetrieval: ["localhost", "127.0.0.1", "::1"].includes(conn.host),
  });
  try {
    await pool.query(`CREATE DATABASE IF NOT EXISTS \`${conn.dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    const customerTable = await pool.query<Array<{ cnt: number | bigint }>>(
      "SELECT COUNT(*) AS cnt FROM information_schema.tables WHERE table_schema = ? AND table_name = 'Customer'",
      [conn.dbName],
    );
    if (Number(customerTable[0]?.cnt ?? 0) > 0) {
      const idx = await pool.query<Array<{ cnt: number | bigint }>>(
        "SELECT COUNT(*) AS cnt FROM information_schema.statistics WHERE table_schema = ? AND table_name = 'Customer' AND index_name = 'Customer_merchantId_id_key'",
        [conn.dbName],
      );
      if (Number(idx[0]?.cnt ?? 0) === 0) {
        await pool.query(
          `CREATE UNIQUE INDEX \`Customer_merchantId_id_key\` ON \`${conn.dbName}\`.\`Customer\`(\`merchantId\`, \`id\`)`,
        );
      }
    }

    const eventTable = await pool.query<Array<{ cnt: number | bigint }>>(
      "SELECT COUNT(*) AS cnt FROM information_schema.tables WHERE table_schema = ? AND table_name = 'LoyaltyEvent'",
      [conn.dbName],
    );
    if (Number(eventTable[0]?.cnt ?? 0) > 0) {
      const bizCol = await pool.query<Array<{ cnt: number | bigint }>>(
        "SELECT COUNT(*) AS cnt FROM information_schema.columns WHERE table_schema = ? AND table_name = 'LoyaltyEvent' AND column_name = 'businessKey'",
        [conn.dbName],
      );
      if (Number(bizCol[0]?.cnt ?? 0) === 0) {
        await pool.query(
          `ALTER TABLE \`${conn.dbName}\`.\`LoyaltyEvent\` MODIFY COLUMN \`type\` ENUM('ORDER_PAID', 'ORDER_REFUNDED', 'CHECKIN', 'CUSTOM_EVENT') NOT NULL`,
        );
        await pool.query(
          `ALTER TABLE \`${conn.dbName}\`.\`LoyaltyEvent\` ADD COLUMN \`businessKey\` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL`,
        );
        await pool.query(
          `UPDATE \`${conn.dbName}\`.\`LoyaltyEvent\` SET \`businessKey\` = \`orderId\` WHERE \`businessKey\` IS NULL`,
        );
        await pool.query(
          `ALTER TABLE \`${conn.dbName}\`.\`LoyaltyEvent\` MODIFY COLUMN \`businessKey\` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL, MODIFY COLUMN \`orderId\` VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL`,
        );
        const oldIdx = await pool.query<Array<{ cnt: number | bigint }>>(
          "SELECT COUNT(*) AS cnt FROM information_schema.statistics WHERE table_schema = ? AND table_name = 'LoyaltyEvent' AND index_name = 'LoyaltyEvent_merchantId_type_orderId_key'",
          [conn.dbName],
        );
        if (Number(oldIdx[0]?.cnt ?? 0) > 0) {
          await pool.query(
            `DROP INDEX \`LoyaltyEvent_merchantId_type_orderId_key\` ON \`${conn.dbName}\`.\`LoyaltyEvent\``,
          );
        }
        await pool.query(
          `CREATE UNIQUE INDEX \`LoyaltyEvent_merchantId_type_businessKey_key\` ON \`${conn.dbName}\`.\`LoyaltyEvent\`(\`merchantId\`, \`type\`, \`businessKey\`)`,
        );
        await pool.query(
          `CREATE INDEX \`LoyaltyEvent_merchantId_orderId_idx\` ON \`${conn.dbName}\`.\`LoyaltyEvent\`(\`merchantId\`, \`orderId\`)`,
        );
      }
    }
  } finally {
    await pool.end();
  }

  execFileSync(
    process.execPath,
    [prismaCliPath, "db", "push", "--config", "prisma7.config.ts"],
    {
      cwd: backendRoot,
      env: {
        ...process.env,
        DATABASE_URL: TEST_DATABASE_URL,
      },
      stdio: "pipe",
    },
  );

  const alterPool = createPool({
    host: conn.host,
    port: conn.port,
    user: conn.user,
    password: conn.password,
    database: conn.dbName,
    allowPublicKeyRetrieval: ["localhost", "127.0.0.1", "::1"].includes(conn.host),
  });
  try {
    await alterPool.query(
      "ALTER TABLE `PointLedger` MODIFY COLUMN `idempotencyKey` VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL",
    );
    await alterPool.query(
      "ALTER TABLE `LoyaltyEvent` MODIFY COLUMN `eventId` VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL, MODIFY COLUMN `orderId` VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL, MODIFY COLUMN `businessKey` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL",
    );
    await alterPool.query(
      "ALTER TABLE `RewardRedemption` MODIFY COLUMN `idempotencyKey` VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL",
    );
    await alterPool.query(
      "ALTER TABLE `Voucher` MODIFY COLUMN `redeemIdempotencyKey` VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL",
    );
    await alterPool.query(
      "ALTER TABLE `VoucherProviderOperation` MODIFY COLUMN `idempotencyKey` VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL",
    );
  } finally {
    await alterPool.end();
  }
}

export async function startIntegrationTestContext(): Promise<TestContext> {
  await ensureTestSchema();

  // Set process.env before dynamically importing env.ts / prisma.ts / app.ts.
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.ADMIN_API_KEY = TEST_ADMIN_KEY;
  process.env.API_KEY_PEPPER = TEST_API_KEY_PEPPER;
  process.env.FRONTEND_ORIGIN = "http://localhost:5173";
  process.env.POINT_EXPIRY_SCHEDULER_ENABLED = "false";
  process.env.SEASON_RESET_SCHEDULER_ENABLED = "false";
  process.env.PROVIDER_RECOVERY_SCHEDULER_ENABLED = "false";

  const [{ app }, { prisma }] = await Promise.all([
    import("../../../../apps/backend/src/app.js"),
    import("../../../../apps/backend/src/lib/prisma.js"),
  ]);

  const server = await new Promise<Server>((resolveServer, rejectServer) => {
    const listener = app.listen(0, "127.0.0.1", () => resolveServer(listener));
    listener.on("error", rejectServer);
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  async function resetDatabase(): Promise<void> {
    await prisma.missionProgress.deleteMany();
    await prisma.mission.deleteMany();
    await prisma.voucherProviderOperation.deleteMany();
    await prisma.voucher.deleteMany();
    await prisma.rewardRedemption.deleteMany();
    await prisma.reward.deleteMany();
    await prisma.loyaltyTierHistory.deleteMany();
    await prisma.loyaltyEvent.deleteMany();
    await prisma.pointLot.deleteMany();
    await prisma.pointLedger.updateMany({ data: { reversalOfId: null } });
    await prisma.pointLedger.deleteMany();
    await prisma.pointWallet.deleteMany();
    await prisma.loyaltyMembership.deleteMany();
    await prisma.loyaltyProgram.updateMany({ data: { activeVersionId: null } });
    await prisma.loyaltyEarnRule.deleteMany();
    await prisma.loyaltyTier.deleteMany();
    await prisma.loyaltyPolicyVersion.deleteMany();
    await prisma.loyaltyProgram.deleteMany();
    await prisma.refreshSession.deleteMany();
    await prisma.customer.deleteMany();
    await prisma.merchantApiKey.deleteMany();
    await prisma.user.updateMany({ data: { merchantId: null } });
    await prisma.merchant.deleteMany();
    await prisma.user.deleteMany();
  }

  await resetDatabase();

  async function close(): Promise<void> {
    await resetDatabase();
    await new Promise<void>((resolveClose, rejectClose) => {
      server.close((error) => {
        if (error) rejectClose(error);
        else resolveClose();
      });
    });
    await prisma.$disconnect();
  }

  return { baseUrl, prisma, resetDatabase, close };
}

export async function apiRequest<T = Record<string, unknown>>(
  baseUrl: string,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
): Promise<JsonResponse<T>> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  let encodedBody: string | undefined;
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    encodedBody = JSON.stringify(options.body);
  }

  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers,
    ...(encodedBody !== undefined ? { body: encodedBody } : {}),
  });

  const rawText = await response.text();
  const body = rawText.length > 0 ? (JSON.parse(rawText) as T) : null;
  const setCookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];

  return {
    status: response.status,
    body,
    setCookies,
  };
}

export function extractRefreshCookiePair(setCookies: string[]): string {
  const found = setCookies.find((cookie) => cookie.startsWith("loyalty_engine_refresh="));
  if (!found) throw new Error("Expected loyalty_engine_refresh cookie in response");
  return found.split(";")[0] ?? found;
}
