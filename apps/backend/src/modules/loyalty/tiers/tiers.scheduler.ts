import { resetDueProgramsBatch } from "./tiers.service.js";
import type { SeasonResetBatchResult } from "./tiers.types.js";

export interface SeasonResetSchedulerOptions {
  enabled: boolean;
  intervalMs: number;
  now?: () => Date;
  onError?: (error: unknown) => void;
}

export class SeasonResetScheduler {
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<void> | null = null;
  private stopped = false;

  constructor(private readonly options: SeasonResetSchedulerOptions) {}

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

  async runOnce(): Promise<SeasonResetBatchResult> {
    return resetDueProgramsBatch({
      now: this.options.now,
      onProgramError: (programId, error) => {
        if (this.options.onError) {
          this.options.onError(error);
        } else {
          console.error(`[SeasonResetScheduler] Reset failed for program ${programId}:`, error);
        }
      },
    });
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
          console.error("[SeasonResetScheduler] Sweep tick failed:", error);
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
