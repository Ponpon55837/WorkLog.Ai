// One record that several computers finish, correct, hide a block of and exchange by export and import only.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { vi } from "vitest";
import {
  privateBlocksOf,
  type FinalizeSessionInput,
  type ProjectDataImportStrategy,
} from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections, builtBeforeReads } from "./build-projections.js";
import { importThrough, type ImportPath } from "./import-paths.js";
import { everyProject } from "./every-project.js";
import { countByTime } from "./row-versions.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

const START = Date.UTC(2031, 0, 1);
const KEY = "Work that every computer finishes";

const blocksOf = (title: string) => privateBlocksOf(title).map((block) => ({ field: "title", ...block }));

export interface Computer {
  readonly name: string;
  readonly path: string;
  readonly backups: string;
  readonly store: WorkIntelligenceStore;
  readonly db: DatabaseSync;
}

export interface Finish {
  title: string;
  startedAt?: string;
  completedAt?: string;
  commitSha?: string;
  branch?: string;
  /** Whether the work goes on: the record stays a start record. */
  inProgress?: boolean;
  /** Whether the write hides the blocks of the title; it leaves them as text otherwise. */
  hide?: boolean;
}

/** The computers of one story, with one clock that every step moves by a minute. Call `close` after it. */
export class ExchangedRecord {
  readonly computers: Computer[];
  readonly root: string;
  sessionId = "";
  private readonly directory = makeTemporaryDirectory("wi-exchanged-record-");
  private minute = 0;
  private keys = 0;

  /** The first computer holds the start of the record, titled `title`, and the others its import. */
  constructor(names: readonly string[], title = "Start") {
    vi.useFakeTimers({ toFake: ["Date"] });
    this.root = join(this.directory, "project");
    mkdirSync(this.root);
    this.computers = names.map((name) => {
      const path = join(this.directory, `${name}.sqlite`);
      const backups = join(this.directory, `${name}-backups`);
      const store = builtBeforeReads(new WorkIntelligenceStore(path, { backup: { directory: backups } }));
      return { name, path, backups, store, db: store.databaseHandle };
    });
    this.tick();
    const [first, ...others] = this.computers;
    const { id } = first!.store.addProject("Fiction", this.root);
    first!.store.updateProject(id, { status: "tracked" });
    this.sessionId = this.finalize(first!, { title, verification: { status: "in_progress" } });
    for (const other of others) {
      this.take(other, first!);
      other.store.updateProject(id, { status: "tracked" });
    }
  }

  close(): void {
    for (const { store } of this.computers) store.close();
    rmSync(this.directory, { recursive: true, force: true });
    vi.useRealTimers();
  }

  tick(): string {
    this.minute += 1;
    vi.setSystemTime(START + this.minute * 60_000);
    return this.time();
  }

  time(minutesAgo = 0): string {
    return new Date(START + (this.minute - minutesAgo) * 60_000).toISOString();
  }

  session(on: Computer) {
    return on.store.getSessionById(this.sessionId)!;
  }

  detail(on: Computer) {
    return on.store.getSessionDetail(this.sessionId)!;
  }

  finish(on: Computer, { title, hide = false, inProgress = false, commitSha, branch, ...times }: Finish): void {
    this.tick();
    this.finalize(on, {
      title,
      startedAt: times.startedAt ?? this.time(20),
      ...(inProgress ? {} : { completedAt: times.completedAt ?? this.time(1) }),
      ...(commitSha ? { git: { commitSha, ...(branch ? { branch } : {}) } } : {}),
      verification: { status: inProgress ? "in_progress" : "passed", summary: `Checked on ${on.name}.` },
      privateSelection: {
        baseVersion: this.session(on).writeRevision!,
        blocks: hide ? blocksOf(title) : [],
      },
    });
  }

  /** Saves the title as an editor does, its blocks hidden or left as text. */
  retitle(on: Computer, title: string, hide = false): void {
    this.tick();
    const saved = on.store.saveSessionEdits(
      {
        sessionId: this.sessionId,
        idempotencyKey: this.key(),
        baseVersion: this.session(on).writeRevision!,
        title,
        privateBlocks: hide ? blocksOf(title) : [],
      },
      "web",
    );
    if (saved.outcome !== "session_edits_saved") throw new Error(JSON.stringify(saved));
  }

  /** Corrects the times or the commit, as a person does after the record was written. */
  correct(on: Computer, said: { startedAt?: string; completedAt?: string; commitSha?: string; branch?: string }): void {
    this.tick();
    const { commitSha, branch, ...times } = said;
    on.store.updateSessionMetadata({
      sessionId: this.sessionId,
      ...times,
      ...(commitSha ? { git: { commitSha, ...(branch ? { branch } : {}) } } : {}),
    });
  }

  /** Takes the later copy of the record: what is kept of the one it replaces is asked, not which one that is. */
  take(to: Computer, from: Computer, path: ImportPath = "bundle", strategy: ProjectDataImportStrategy = "newer-wins") {
    this.tick();
    countByTime(to.store, from.store);
    return importThrough(path, to.store, from.store.exportProjectData(everyProject(from.store)), { strategy });
  }

  /** The notes earlier imports left, by field in the order they were made. */
  importNotes(on: Computer) {
    return this.detail(on)
      .events.filter((event) => event.details?.replacedBy === "import")
      .map(({ occurredAt, details }) => ({ occurredAt, ...(details as { field: string; previous: unknown }) }));
  }

  /** The tables whose rows hold `text`, the derived ones caught up first. */
  tablesHolding(on: Computer, text: string): string[] {
    buildProjections(on.store);
    const tables = on.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
    return tables
      .map(({ name }) => String(name))
      .filter((name) => {
        const rows = on.db.prepare(`SELECT * FROM "${name}"`);
        rows.setReadBigInts(true);
        return JSON.stringify(rows.all(), (_key, value) =>
          typeof value === "bigint" ? String(value) : value,
        ).includes(text);
      });
  }

  private key(): string {
    return `write-${(this.keys += 1)}`;
  }

  /** The key of the record where it is: the one it was started under, or its address on a computer that took it. */
  private recordKey(on: Computer): string {
    return on.store.getSessionById(this.sessionId)?.idempotencyKey ?? KEY;
  }

  private finalize(on: Computer, input: Partial<FinalizeSessionInput> & { title: string }): string {
    const result = on.store.finalizeSession({
      projectRoot: this.root,
      idempotencyKey: this.recordKey(on),
      externalSessionId: KEY,
      summary: "Synthetic.",
      workSummary: { outcomes: ["Done"], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["README.md"],
      ...input,
    });
    if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
    return result.session.id;
  }
}
