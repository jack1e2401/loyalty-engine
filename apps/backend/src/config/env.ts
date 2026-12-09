import "dotenv/config";

const port = Number(process.env.PORT ?? 3001);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

const pointExpiryIntervalMs = Number(process.env.POINT_EXPIRY_INTERVAL_MS ?? 300_000);
if (!Number.isInteger(pointExpiryIntervalMs) || pointExpiryIntervalMs < 1_000) {
  throw new Error("POINT_EXPIRY_INTERVAL_MS must be an integer >= 1000");
}

const pointExpiryBatchSize = Number(process.env.POINT_EXPIRY_BATCH_SIZE ?? 100);
if (!Number.isInteger(pointExpiryBatchSize) || pointExpiryBatchSize < 1 || pointExpiryBatchSize > 1000) {
  throw new Error("POINT_EXPIRY_BATCH_SIZE must be an integer between 1 and 1000");
}

const seasonResetIntervalMs = Number(process.env.SEASON_RESET_INTERVAL_MS ?? 300_000);
if (!Number.isInteger(seasonResetIntervalMs) || seasonResetIntervalMs < 1_000) {
  throw new Error("SEASON_RESET_INTERVAL_MS must be an integer >= 1000");
}

const providerRecoveryIntervalMs = Number(process.env.PROVIDER_RECOVERY_INTERVAL_MS ?? 60_000);
if (!Number.isInteger(providerRecoveryIntervalMs) || providerRecoveryIntervalMs < 1_000) {
  throw new Error("PROVIDER_RECOVERY_INTERVAL_MS must be an integer >= 1000");
}

const providerRecoveryBatchSize = Number(process.env.PROVIDER_RECOVERY_BATCH_SIZE ?? 50);
if (
  !Number.isInteger(providerRecoveryBatchSize) ||
  providerRecoveryBatchSize < 1 ||
  providerRecoveryBatchSize > 500
) {
  throw new Error("PROVIDER_RECOVERY_BATCH_SIZE must be an integer between 1 and 500");
}

const eventSupportedCurrenciesRaw = process.env.EVENT_SUPPORTED_CURRENCIES ?? "VND";
const eventSupportedCurrencies = Array.from(
  new Set(
    eventSupportedCurrenciesRaw
      .split(",")
      .map((item) => item.trim().toUpperCase())
      .filter((item) => item.length > 0),
  ),
);

export const env = {
  port,
  frontendOrigin: process.env.FRONTEND_ORIGIN ?? "http://localhost:5173",
  databaseUrl: process.env.DATABASE_URL,
  jwtSecret: process.env.JWT_SECRET,
  adminApiKey: process.env.ADMIN_API_KEY ?? "",
  apiKeyPepper: process.env.API_KEY_PEPPER ?? "",
  pointExpirySchedulerEnabled: process.env.POINT_EXPIRY_SCHEDULER_ENABLED !== "false",
  pointExpiryIntervalMs,
  pointExpiryBatchSize,
  seasonResetSchedulerEnabled: process.env.SEASON_RESET_SCHEDULER_ENABLED !== "false",
  seasonResetIntervalMs,
  providerRecoverySchedulerEnabled: process.env.PROVIDER_RECOVERY_SCHEDULER_ENABLED !== "false",
  providerRecoveryIntervalMs,
  providerRecoveryBatchSize,
  eventSupportedCurrencies: eventSupportedCurrencies.length > 0 ? eventSupportedCurrencies : ["VND"],
};

if (!env.jwtSecret || Buffer.byteLength(env.jwtSecret, "utf8") < 32) {
  throw new Error("JWT_SECRET must be configured with at least 32 bytes");
}
