import { env } from "./config/env.js";
import { app } from "./app.js";
import { prisma } from "./lib/prisma.js";
import { PointExpiryScheduler } from "./modules/loyalty/points/points.scheduler.js";

const expiryScheduler = new PointExpiryScheduler({
  enabled: env.pointExpirySchedulerEnabled,
  intervalMs: env.pointExpiryIntervalMs,
  batchSize: env.pointExpiryBatchSize,
});

const server = app.listen(env.port, () => {
  console.log(`Loyalty Engine backend listening on http://localhost:${env.port}`);
  expiryScheduler.start();
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down gracefully...`);
  await expiryScheduler.stop();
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
