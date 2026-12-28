import type { WorkIntelligenceStore } from "@work-intelligence/storage";
import type { BackupWorkerClient, DeletionObserver } from "./backup-worker-client.js";

type OwedStore = Pick<WorkIntelligenceStore, "owesFileRewrite">;
type OwedWorker = Pick<BackupWorkerClient, "finishOwedDeletion" | "interrupt" | "stopNow">;

/**
 * Finishes the file rewrite an interrupted permanent deletion still owes. It takes as long as the file is large, so a
 * child process of its own does it: requests are answered and imports run meanwhile, and closing the API ends it at
 * once, which leaves the debt for the next start. A new deletion ends it too: that one rewrites the file for every debt
 * before it, and would be refused while the catch-up holds the database.
 */
export class DeletionCatchUp implements DeletionObserver {
  private running?: Promise<void>;
  private wanted = false;
  private deletions = 0;
  private stopped = false;

  public constructor(
    private readonly store: OwedStore,
    private readonly worker: OwedWorker,
  ) {}

  /** Asked again while it runs, it looks once more after: a deletion may owe more than the running rewrite pays. */
  public start(): void {
    this.wanted = true;
    if (this.running || !this.mayPay()) return;
    this.running = this.payWhileWanted();
  }

  public deletionStarted(): void {
    this.deletions += 1;
    this.worker.interrupt();
  }

  public deletionEnded(): void {
    this.deletions -= 1;
    this.start();
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    await this.worker.stopNow();
    await this.running;
  }

  private mayPay(): boolean {
    return !this.stopped && this.deletions === 0;
  }

  private async payWhileWanted(): Promise<void> {
    while (this.wanted && this.mayPay()) {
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
      if (!this.mayPay()) return;
      console.error(`Rewriting the database file failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
