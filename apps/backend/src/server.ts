import { env } from "./config/env.js";
import { app } from "./app.js";
import { prisma } from "./lib/prisma.js";
import { PointExpiryScheduler } from "./modules/loyalty/points/points.scheduler.js";
import { ProviderRecoveryScheduler } from "./modules/loyalty/rewards/rewards.scheduler.js";
import { SeasonResetScheduler } from "./modules/loyalty/tiers/tiers.scheduler.js";

const expiryScheduler = new PointExpiryScheduler({
  enabled: env.pointExpirySchedulerEnabled,
  intervalMs: env.pointExpiryIntervalMs,
  batchSize: env.pointExpiryBatchSize,
});

const seasonResetScheduler = new SeasonResetScheduler({
  enabled: env.seasonResetSchedulerEnabled,
  intervalMs: env.seasonResetIntervalMs,
});

const providerRecoveryScheduler = new ProviderRecoveryScheduler({
  enabled: env.providerRecoverySchedulerEnabled,
  intervalMs: env.providerRecoveryIntervalMs,
  batchSize: env.providerRecoveryBatchSize,
});

const server = app.listen(env.port, () => {
  console.log(`Loyalty Engine backend listening on http://localhost:${env.port}`);
  expiryScheduler.start();
  seasonResetScheduler.start();
  providerRecoveryScheduler.start();
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down gracefully...`);
  await Promise.all([
    expiryScheduler.stop(),
    seasonResetScheduler.stop(),
    providerRecoveryScheduler.stop(),
  ]);
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  await prisma.$disconnect();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
