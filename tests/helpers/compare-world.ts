import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { DATABASE_NAME } from "./restore-world.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

/*
 * A live database, its backups and the writes a person or an Agent makes, for the preview before a whole backup is
 * restored (#568), with the truth read from whole tables in JavaScript: no product query, revision or hash. Synthetic.
 */

type VerificationStatus = "passed" | "failed" | "in_progress" | "not_run";

const at = (minute: number): string => new Date(Date.UTC(2026, 0, 1) + minute * 60_000).toISOString();

export function raw<T>(path: string, run: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try {
    return run(db);
  } finally {
    db.close();
  }
}

interface SessionRow {
  id: string;
  verification_json: string | null;
  voided_at: string | null;
}

function sessionsOf(path: string): SessionRow[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("SELECT * FROM sessions").all() as unknown as SessionRow[];
  } finally {
    db.close();
  }
}

function verificationOf(row: SessionRow): string {
  try {
    const value = JSON.parse(row.verification_json ?? "") as { status?: unknown; gaps?: unknown[] } | null;
    return value?.status === "passed" && value.gaps?.length ? "partial" : String(value?.status ?? "not_supplied");
  } catch {
    return "not_supplied";
  }
}

export function truthOf(
  currentPath: string,
  backupPath: string,
): { onlyCurrent: number; onlyBackup: number; stateChanged: number } {
  const current = sessionsOf(currentPath);
  const backup = new Map(sessionsOf(backupPath).map((row) => [row.id, row]));
  const here = new Set(current.map((row) => row.id));
  const changed = (row: SessionRow): boolean => {
    const other = backup.get(row.id);
    if (!other) return false;
    return verificationOf(row) !== verificationOf(other) || (row.voided_at === null) !== (other.voided_at === null);
  };
  return {
    onlyCurrent: current.filter((row) => !backup.has(row.id)).length,
    onlyBackup: [...backup.keys()].filter((id) => !here.has(id)).length,
    stateChanged: current.filter(changed).length,
  };
}

export class CompareWorld {
  readonly path: string;
  readonly projectRoot: string;
  readonly backups: string;
  private store: WorkIntelligenceStore | undefined;
  private keys = 0;
  private minute = 1000;

  constructor(
    readonly root: string,
    private readonly project = "Apiary",
  ) {
    this.path = join(root, DATABASE_NAME);
    this.backups = join(root, "backups");
    this.projectRoot = join(root, "project");
    mkdirSync(this.projectRoot, { recursive: true });
  }

  static create(roots: string[]): CompareWorld {
    const root = makeTemporaryDirectory("work-intelligence-compare-");
    roots.push(root);
    return new CompareWorld(root).seed();
  }

  start(): WorkIntelligenceStore {
    this.store ??= new WorkIntelligenceStore(this.path, { backup: { directory: this.backups } });
    return this.store;
  }

  stop(): void {
    this.store?.close();
    this.store = undefined;
  }

  seed(): this {
    this.write((store) => {
      store.updateProject(store.addProject(this.project, this.projectRoot).id, { status: "tracked" });
    });
    return this;
  }

  write<T>(run: (store: WorkIntelligenceStore) => T): T {
    const running = this.store !== undefined;
    try {
      return run(this.start());
    } finally {
      if (!running) this.stop();
    }
  }

  add(status: VerificationStatus | null = "passed", completed = (this.minute += 1)): string {
    this.keys += 1;
    const result = this.write((store) =>
      store.finalizeSession({
        projectRoot: this.projectRoot,
        idempotencyKey: `session-key-${this.keys}`,
        title: `Synthetic ${this.keys}`,
        summary: `Synthetic work ${this.keys}`,
        completedAt: at(completed),
        ...(status ? { verification: { status, summary: "synthetic" } } : {}),
      }),
    );
    if (result.outcome !== "finalized") throw new Error(`not finalized: ${result.outcome}`);
    return result.session.id;
  }

  verify(id: string, status: VerificationStatus, summary = "corrected", gaps?: string[]): void {
    const verification = { status, summary, ...(gaps ? { gaps } : {}) };
    this.write((store) => store.updateSessionVerification(id, verification, "web"));
  }

  voided(id: string, voided: boolean): void {
    this.write((store) => store.setSessionVoid({ sessionId: id, voided, ...(voided ? { reason: "wrong" } : {}) }));
  }

  /** Permanent deletion takes a voided Session only. */
  remove(id: string): void {
    this.voided(id, true);
    this.write((store) => store.deleteSession(id));
  }

  retitle(id: string, title: string): void {
    this.write((store) => store.updateSessionTitle({ sessionId: id, title }));
  }

  ids(): string[] {
    return sessionsOf(this.path).map((row) => row.id);
  }

  /** A backup of the live file, under a name of its own that no pruning removes. */
  backup(name: string): string {
    const kept = join(this.root, `${name}.bak`);
    this.write((store) => store.exportTo(kept));
    return kept;
  }
}

/** A and B in the backup; then A's verification corrected, B deleted and C recorded with an older completion (#568). */
export function issueWorld(roots: string[]): { world: CompareWorld; source: string; a: string; c: string } {
  const world = CompareWorld.create(roots);
  const a = world.add("passed", 600);
  const b = world.add("passed", 700);
  const source = world.backup("chosen");
  world.verify(a, "failed");
  world.remove(b);
  const c = world.add("passed", 100);
  return { world, source, a, c };
}

/** A database from before migration 31: no `change_revisions`, so nothing in it counts its writes. */
export function dropRevisionTable(path: string): void {
  raw(path, (db) => {
    const triggers = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND sql LIKE '%change_revisions%'")
      .all() as unknown as { name: string }[];
    for (const { name } of triggers) db.exec(`DROP TRIGGER "${name}"`);
    db.exec("DROP TABLE change_revisions; DELETE FROM schema_migrations WHERE version >= 31");
  });
}

/** A copy of a committed upgrade sample: opened in place it would get `-wal` and `-shm` files. */
export function olderBackup(world: CompareWorld, fixture: string): string {
  const copy = join(world.root, "old.bak");
  cpSync(fixture, copy);
  return copy;
}
