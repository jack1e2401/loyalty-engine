import { pointEngineService } from "./points.service.js";
import type { PointEngineHooks } from "./points.types.js";

export interface PointExpirySchedulerOptions {
  enabled: boolean;
  intervalMs: number;
  batchSize: number;
  hooks?: PointEngineHooks;
  onError?: (error: unknown) => void;
}

export class PointExpiryScheduler {
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<void> | null = null;
  private stopped = false;

  constructor(private readonly options: PointExpirySchedulerOptions) {}

  start(): void {
    if (!this.options.enabled || this.timer !== null) {
      return;
    }
    this.stopped = false;
    this.timer = setInterval(() => {
      void this.triggerTick();
    }, this.options.intervalMs);
    this.timer.unref();
  }

  async runOnce(): Promise<{ walletsProcessed: number; lotsExpired: number; totalExpiredAmount: string }> {
    return pointEngineService.expireDueLotsBatch(this.options.batchSize, this.options.hooks);
  }

  private async triggerTick(): Promise<void> {
    if (this.stopped || this.inFlight !== null) {
      return;
    }

    const work = (async () => {
      try {
        await this.runOnce();
      } catch (error) {
        if (this.options.onError) {
          this.options.onError(error);
        } else {
          console.error("[PointExpiryScheduler] Sweep tick failed:", error);
        }
      }
    })();

    this.inFlight = work;
    try {
      await work;
    } finally {
      this.inFlight = null;
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.inFlight !== null) {
      await this.inFlight;
    }
  }
}
