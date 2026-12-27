import type { WorkIntelligenceStore } from "@work-intelligence/storage";
import type { BackupWorkerClient } from "./backup-worker-client.js";

type OwedStore = Pick<WorkIntelligenceStore, "owesFileRewrite">;
type OwedWorker = Pick<BackupWorkerClient, "finishOwedDeletion" | "stopNow">;

/**
 * Finishes the file rewrite an interrupted permanent deletion still owes. It takes as long as the file is large, so a
 * child process of its own does it: requests are answered and imports run meanwhile, and closing the API ends it at
 * once, which leaves the debt for the next start.
 */
export class DeletionCatchUp {
  private running?: Promise<void>;
  private stopped = false;

  public constructor(
    private readonly store: OwedStore,
    private readonly worker: OwedWorker,
  ) {}

  public start(): void {
    if (this.stopped || this.running) return;
    this.running = this.pay().finally(() => {
      this.running = undefined;
    });
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    await this.worker.stopNow();
    await this.running;
  }

  private async pay(): Promise<void> {
    try {
      if (!this.store.owesFileRewrite()) return;
      const finished = await this.worker.finishOwedDeletion();
      console.error(
        finished
          ? "The database file was rewritten after an interrupted permanent deletion."
          : "The database file still has to be rewritten after a permanent deletion; it is tried again later.",
      );
    } catch (error) {
      if (this.stopped) return;
      console.error(`Rewriting the database file failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
