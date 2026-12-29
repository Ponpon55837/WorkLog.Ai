import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import type { LongWriteJob } from "./long-write-worker.js";
import { BarrierSandbox, type Waiter } from "./old-writer-barrier.js";

const WORKER = join(import.meta.dirname, "long-write-worker.ts");
/** In the text of the Sessions to delete and nowhere else; its characters stand whole in no other record. */
export const MARKER = "zqxjkvw".repeat(6);

export interface LongWriteAnswer {
  readonly type: "done";
  readonly result: unknown;
  readonly steps: string[];
}

/** A database of two tracked projects in a folder of its own, and other processes that write to it for long. */
export class LongWriteWorld {
  public readonly sandbox = new BarrierSandbox();
  public readonly databasePath = join(this.sandbox.root, "work-intelligence.sqlite");
  public readonly backupDirectory = join(this.sandbox.root, "backups");
  private readonly stores: WorkIntelligenceStore[] = [];

  public open(): WorkIntelligenceStore {
    const store = new WorkIntelligenceStore(this.databasePath, { backup: { directory: this.backupDirectory } });
    this.stores.push(store);
    return store;
  }

  public close(store: WorkIntelligenceStore): void {
    this.stores.splice(this.stores.indexOf(store), 1);
    store.close();
  }

  public project(store: WorkIntelligenceStore, name: string): { id: string; root: string } {
    const root = join(this.sandbox.root, name);
    mkdirSync(root, { recursive: true });
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    return { id, root };
  }

  /** The job, once its process stands ready; `go` starts it. */
  public async worker(action: LongWriteJob["action"], killBefore?: number): Promise<Waiter & { go(): Waiter }> {
    const job: LongWriteJob = {
      databasePath: this.databasePath,
      backupDirectory: this.backupDirectory,
      action,
      ...(killBefore === undefined ? {} : { killBefore }),
    };
    const waiter = this.sandbox.spawnIpc(WORKER, [JSON.stringify(job)]);
    await waiter.waitFor(action.type === "hold" ? "holding" : "ready");
    return Object.assign(waiter, {
      go: () => {
        waiter.send({ type: "go" });
        return waiter;
      },
    });
  }

  public async run(action: LongWriteJob["action"]): Promise<LongWriteAnswer> {
    return (await this.worker(action)).go().waitFor<LongWriteAnswer>("done");
  }

  public staging(): string[] {
    const folders = [this.sandbox.root, this.backupDirectory];
    return folders.flatMap((folder) => names(folder)).filter((name) => name.startsWith(".wi-"));
  }

  public backups(): string[] {
    return names(this.backupDirectory).filter((name) => name.endsWith(".sqlite"));
  }

  /** Whether the text of a deleted Session is still in the file or its WAL. */
  public markerInFile(marker = MARKER): boolean {
    return names(this.sandbox.root)
      .filter((name) => /^work-intelligence\.sqlite(-wal)?$/.test(name))
      .some((name) => readFileSync(join(this.sandbox.root, name)).includes(marker));
  }

  public async dispose(): Promise<void> {
    await this.sandbox.stopAll();
    for (const store of this.stores.splice(0)) store.close();
    rmSync(this.sandbox.root, { recursive: true, force: true });
  }
}

function names(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

export function finalize(store: WorkIntelligenceStore, projectRoot: string, key: string, text = key) {
  const result = store.finalizeSession({
    projectRoot,
    idempotencyKey: key,
    title: `Synthetic ${key}`,
    summary: `Synthetic summary ${text}.`,
    changedFiles: ["src/fixture.ts"],
  });
  if (result.outcome !== "finalized") throw new Error(result.outcome);
  return result;
}

export function busyTimeout(db: DatabaseSync, ms: number): void {
  db.exec(`PRAGMA busy_timeout = ${ms}`);
}
