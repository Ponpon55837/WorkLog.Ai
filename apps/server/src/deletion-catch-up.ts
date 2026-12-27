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
  private wanted = false;
  private stopped = false;

  public constructor(
    private readonly store: OwedStore,
    private readonly worker: OwedWorker,
  ) {}

  /** Asked again while it runs, it looks once more after: a deletion may owe more than the running rewrite pays. */
  public start(): void {
    if (this.stopped) return;
    this.wanted = true;
    this.running ??= this.payWhileWanted();
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    await this.worker.stopNow();
    await this.running;
  }

  private async payWhileWanted(): Promise<void> {
    while (this.wanted && !this.stopped) {
      this.wanted = false;
      await this.pay();
    }
    this.running = undefined;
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
