// A product store on a file, and random histories over the product's own writers with rows written by SQL between them,
// for the path projection (#659). Whenever it is current, the projection must equal what the facts give.
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import {
  isProjectionCurrent,
  resetProjection,
  runProjectionSlice,
  type ProjectionDefinition,
} from "../../packages/storage/src/projector/projector.js";
import { SESSION_PATHS, sessionPathsProjection } from "../../packages/storage/src/projector/session-paths.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { groupedStats, hashedPathSets, hashOf, pathSets, pathTables, pathTruth } from "./session-paths-truth.js";
import { all, run } from "./projector-toy.js";
import { mulberry32 } from "./graph-world.js";
import { importChoosing } from "./import-choices.js";
import { idsFrom } from "./seeded-ids.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

const SCRATCH = existsSync("/dev/shm") ? "/dev/shm" : tmpdir();
const scratch = (): string => makeTemporaryDirectory("session-paths-", SCRATCH);

export interface Opened {
  readonly store: WorkIntelligenceStore;
  readonly db: DatabaseSync;
  readonly directory: string;
}

const storeDatabase = (store: WorkIntelligenceStore): DatabaseSync => (store as unknown as { db: DatabaseSync }).db;

/** An empty database of the product, made once: the migrations of a new file take longer than a history. */
let template: string | undefined;

function emptyDatabase(): string {
  if (template) return template;
  const directory = scratch();
  process.on("exit", () => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "empty.sqlite");
  const store = new WorkIntelligenceStore(path);
  storeDatabase(store).exec("PRAGMA wal_checkpoint(TRUNCATE)");
  store.close();
  return (template = path);
}

export function openStore(directory = scratch()): Opened {
  const file = join(directory, "w.sqlite");
  if (!existsSync(file)) copyFileSync(emptyDatabase(), file);
  const store = new WorkIntelligenceStore(file, { backup: { directory: join(directory, "backups"), keep: 1 } });
  const db = storeDatabase(store);
  db.exec("PRAGMA synchronous = OFF");
  return { store, db, directory };
}

export function closeStore({ store, directory }: Opened): void {
  store.close();
  rmSync(directory, { recursive: true, force: true });
}

export function slice(db: DatabaseSync, projection: ProjectionDefinition, work: "changes" | "walk", units = 500): void {
  assert.equal(runProjectionSlice(db, projection, work, { maxEntities: units }).busy, false);
}

export function settle(db: DatabaseSync, projection: ProjectionDefinition, units = 500): void {
  for (let i = 0; i < 10_000 && !isProjectionCurrent(db, projection); i += 1) {
    slice(db, projection, "changes", units);
    slice(db, projection, "walk", units);
  }
  assert.ok(isProjectionCurrent(db, projection), "the projection never became current");
}

export function checkPaths(db: DatabaseSync, bits = 48): void {
  const held = pathTables(db);
  assert.deepStrictEqual(held, pathTruth(db, bits));
  assert.deepStrictEqual(held.stats, groupedStats(db));
  assert.deepStrictEqual(pathSets(db), hashedPathSets(db));
}

/** Park and Miller: the same history for the same seed. */
function random(seed: number): (n: number) => number {
  let state = (Math.imul(seed + 1, 2_654_435_761) >>> 0) % 2_147_483_647 || 1;
  return (n) => (state = Number((BigInt(state) * 48_271n) % 2_147_483_647n)) % n;
}

const NAMES = [
  "a.ts",
  "A.ts",
  "src/a.ts",
  "SRC/a.ts",
  "src/b.ts",
  "src/lib/c.ts",
  "caf\u00e9.ts",
  "cafe\u0301.ts",
  "J\u030c.ts",
  "\u01f0.ts",
  "\u0130.ts",
  "\u6587/x.ts",
  "src/lib",
  "src0.ts",
];
const ODD = [
  ".//a.ts",
  "src\\a.ts",
  "src//a.ts",
  "././src/b.ts",
  "src/lib/",
  "/abs/a.ts",
  "\\\\srv\\share\\a.ts",
  "C:\\w\\a.ts",
  "a/\ud800.ts",
  "n\nl.ts",
  " a.ts",
  ".",
  "\ufacf.ts",
  "\ud84a\udc4a.ts",
];
const BAD: unknown[] = ["", "./", "/", "x\0y", 7, null, { path: "a.ts" }, ["a.ts"]];
const STATUSES = ["passed", "failed", "not_run", "in_progress"] as const;
const RAW_JSON = ["null", "{}", "[", "", "7", '"a.ts"', '["a.ts",]', '["a.ts",""]', '[null,"a.ts"]', "[[]]"];
const RAW_STATUS = [
  null,
  "null",
  "{}",
  '{"status":null}',
  '{"status":"failed"}',
  '{"status":5}',
  '{"status":"other"}',
  "[",
  "",
  "[]",
];
/** The writers of the product: a throw of theirs on a bad row written here is a refusal that writes nothing. */
const PRODUCT = new Set([
  "finalize",
  "files",
  "retime",
  "status",
  "confirm",
  "title",
  "void",
  "restore",
  "delete session",
  "delete project",
  "import",
  "handoff import",
]);
const DAY = 86_400_000;
const instant = (n: number): string => new Date(Date.UTC(2026, 0, 1) + n * DAY).toISOString();

type Step = readonly [weight: number, kind: string, act: () => unknown];

class History {
  readonly counts: Record<string, number> = {};
  checks = 0;
  private readonly next: (n: number) => number;
  private opened = openStore();
  private readonly projects: Array<{ id: string; name: string; root: string }> = [];
  private serial = 0;
  private version = 1;
  private projection: ProjectionDefinition;

  constructor(
    seed: number,
    private readonly bits: 3 | 48,
    /** With it the history runs the product's own projection and hands its store over after every step, settled or not. */
    private readonly reads?: (opened: Opened, next: (n: number) => number, settled: boolean) => void,
  ) {
    this.next = random(seed);
    idsFrom(mulberry32(seed));
    this.projection = this.make(1);
    this.addProject();
  }

  step(): void {
    const steps = this.steps();
    let ticket = this.next(steps.reduce((sum, [weight]) => sum + weight, 0));
    const [, kind, act] = steps.find(([weight]) => (ticket -= weight) < 0)!;
    try {
      if (act() !== false) this.counts[kind] = (this.counts[kind] ?? 0) + 1;
    } catch (error) {
      if (!PRODUCT.has(kind) || error instanceof assert.AssertionError) throw error;
      this.counts.refused = (this.counts.refused ?? 0) + 1;
    }
    for (let slices = this.next(4); slices > 0; slices -= 1) {
      slice(this.db, this.projection, this.pick(["changes", "changes", "walk"]), 1 + this.next(6));
    }
    if (this.next(8) === 0 && isProjectionCurrent(this.db, this.projection)) this.verify();
    this.reads?.(this.opened, this.next, false);
  }

  /** Settled, the projection equals the truth, and running the rule for every Session again writes no row. */
  finish(): void {
    settle(this.db, this.projection, 7);
    this.verify();
    this.reads?.(this.opened, this.next, true);
    const total = () => all<{ n: number }>(this.db, "SELECT total_changes() AS n")[0]!.n;
    const sessions = all(this.db, "SELECT id FROM sessions");
    run(this.db, "INSERT INTO projection_walks VALUES ('session_paths', '', '', NULL)");
    const before = total();
    slice(this.db, this.projection, "walk", sessions.length + 1);
    // Ending the walk is the only row written.
    assert.equal(total() - before, 1, "a replay rewrote rows");
  }

  /** Random steps reach it about three times in 30 histories, so a test that asks for one makes it. */
  deleteOneProject(): void {
    this.addProject();
    this.deleteProject();
    this.counts["delete project"] = (this.counts["delete project"] ?? 0) + 1;
  }

  close(): void {
    closeStore(this.opened);
  }

  private get db(): DatabaseSync {
    return this.opened.db;
  }

  private get store(): WorkIntelligenceStore {
    return this.opened.store;
  }

  private make(version: number): ProjectionDefinition {
    if (this.reads) return SESSION_PATHS;
    const hash = this.bits === 3 ? (project: string, text: string) => hashOf(project, text, 3) : undefined;
    return { ...sessionPathsProjection(hash), version };
  }

  private verify(): void {
    this.checks += 1;
    checkPaths(this.db, this.bits);
  }

  private pick<T>(list: readonly T[]): T {
    return list[this.next(list.length)]!;
  }

  private session(where = "1"): string | undefined {
    const ids = all<{ id: string }>(this.db, `SELECT id FROM sessions WHERE ${where} ORDER BY id`);
    return ids.length ? this.pick(ids).id : undefined;
  }

  private onSession(act: (id: string) => unknown, where?: string): unknown {
    const id = this.session(where);
    return id === undefined ? false : act(id);
  }

  private files(): string[] {
    const wide = this.next(12) === 0 ? 19 + this.next(16) : 0;
    return [
      ...Array.from({ length: this.next(4) }, () => this.pick(NAMES)),
      ...Array.from({ length: wide }, (_, i) => `wide/${i}.ts`),
    ];
  }

  private changes(names: readonly unknown[] = NAMES): Array<Record<string, unknown>> {
    return Array.from({ length: this.next(3) }, () => {
      const status = this.pick(["renamed", "renamed", "modified", "added"]);
      return { path: this.pick(names), status, ...(status === "renamed" ? { previousPath: this.pick(names) } : {}) };
    });
  }

  private addProject(): void {
    const name = `p${(this.serial += 1)}`;
    const root = join(this.opened.directory, name);
    mkdirSync(join(root, ".openspec/handoffs"), { recursive: true });
    const { id } = this.store.addProject(name, root);
    this.store.updateProject(id, { status: "tracked" });
    this.projects.push({ id, name, root });
  }

  private deleteProject(): unknown {
    const [project] = this.projects.splice(this.next(this.projects.length), 1);
    return this.store.deleteProject(project!.id, project!.name);
  }

  private finalize(store: WorkIntelligenceStore, root: string): string | undefined {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `k${(this.serial += 1)}`,
      title: "Synthetic",
      summary: "Synthetic.",
      changedFiles: this.files(),
      changedFileChanges: this.changes() as never,
      completedAt: instant(this.next(8)),
      verification: { status: this.pick(STATUSES) },
    });
    return result.outcome === "finalized" ? result.session.id : undefined;
  }

  private write(id: string, column: string, value: string | null | Uint8Array): void {
    run(this.db, `UPDATE sessions SET ${column} = ? WHERE id = ?`, value, id);
  }

  private rawFiles(): unknown[] {
    const pool: unknown[] = [...NAMES, ...ODD, ...(this.next(3) === 0 ? BAD : [])];
    const length = this.next(8) === 0 ? 18 + this.next(16) : this.next(5);
    return Array.from({ length }, (_, i) => (i > 6 ? `w${i}.ts` : this.pick(pool)));
  }

  /** Another machine's project, imported with a remap; now and then the same rows again, changed. */
  private import(): void {
    const target = this.pick(this.projects);
    const other = openStore();
    try {
      const root = join(other.directory, "elsewhere");
      mkdirSync(root);
      const { id } = other.store.addProject("elsewhere", root);
      other.store.updateProject(id, { status: "tracked" });
      const made = [this.finalize(other.store, root), this.finalize(other.store, root)];
      const send = () =>
        importChoosing(this.store, {
          bundle: JSON.parse(JSON.stringify(other.store.exportProjectData({ projectIds: [id] }))),
          remap: [{ from: root, to: target.root }],
          strategy: "newer-wins",
        });
      const first = send();
      this.counts.imported = (this.counts.imported ?? 0) + (first.additions.sessions ?? 0);
      if (made[0] && this.next(2)) {
        other.store.updateSessionMetadata({ sessionId: made[0], changedFiles: this.files() });
        send();
      }
    } finally {
      closeStore(other);
    }
  }

  private handoff(): void {
    const { root } = this.pick(this.projects);
    const path = `.openspec/handoffs/h${(this.serial += 1)}.md`;
    writeFileSync(
      join(root, path),
      `# H\n\nStatus: complete\nRecorded date: 2026-01-04\n\n## Summary\nSynthetic ${this.serial}.\n\n## Changed files\n- src/a.ts\n- h.ts\n`,
    );
    this.store.importHandoffs({ projectRoot: root, sourcePaths: [path] });
  }

  private steps(): Step[] {
    const metadata = (id: string, fields: Record<string, unknown>) =>
      this.store.updateSessionMetadata({ sessionId: id, ...fields });
    const voided = (id: string, value: boolean) =>
      this.store.setSessionVoid({ sessionId: id, voided: value, reason: "x" });
    return [
      [18, "finalize", () => this.finalize(this.store, this.pick(this.projects).root)],
      [
        8,
        "files",
        () =>
          this.onSession((id) =>
            metadata(id, {
              changedFiles: this.files(),
              changedFilesMode: this.pick(["replace", "merge"]),
              changedFileChanges: this.changes(),
            }),
          ),
      ],
      [5, "retime", () => this.onSession((id) => metadata(id, { completedAt: instant(this.next(8)) }))],
      [
        5,
        "status",
        () =>
          this.onSession((id) => this.store.updateSessionVerification(id, { status: this.pick(STATUSES) }, "agent")),
      ],
      [
        3,
        "confirm",
        () =>
          this.onSession(
            (id) => metadata(id, { changedFiles: [], changedFilesMode: "replace" }),
            "changed_files_json = '[]'",
          ),
      ],
      [2, "title", () => this.onSession((id) => this.store.updateSessionTitle({ sessionId: id, title: "T" }))],
      [7, "void", () => this.onSession((id) => voided(id, true), "voided_at IS NULL")],
      [5, "restore", () => this.onSession((id) => voided(id, false), "voided_at IS NOT NULL")],
      [2, "delete session", () => this.onSession((id) => this.store.deleteSession(id), "voided_at IS NOT NULL")],
      [1, "delete project", () => (this.projects.length < 2 ? false : this.deleteProject())],
      [1, "add project", () => (this.projects.length < 4 ? this.addProject() : false)],
      [1, "import", () => this.import()],
      [1, "handoff import", () => this.handoff()],
      [
        6,
        "raw files",
        () => this.onSession((id) => this.write(id, "changed_files_json", JSON.stringify(this.rawFiles()))),
      ],
      [
        5,
        "raw changes",
        () =>
          this.onSession((id) => {
            const changes: unknown[] = this.changes([...NAMES, ...ODD, ...BAD]);
            if (this.next(4) === 0) changes.push(this.pick([null, 5, {}, { path: "a.ts", previousPath: null }]));
            if (this.next(6) === 0) {
              for (let i = 0; i < 16; i += 1) changes.push({ path: `r${i}`, previousPath: `o${i}` });
            }
            this.write(id, "changed_file_changes_json", JSON.stringify(changes));
          }),
      ],
      [
        2,
        "raw json",
        () =>
          this.onSession((id) =>
            this.write(
              id,
              this.pick(["changed_files_json", "changed_file_changes_json"]),
              this.next(6) === 0 ? new Uint8Array([91, 34, 0xff, 34, 93]) : this.pick(RAW_JSON),
            ),
          ),
      ],
      [
        1,
        "raw utf-8",
        () =>
          // Two names that are one in JavaScript and two in SQLite: the counts from the lists see two.
          !this.reads &&
          this.db.exec(`UPDATE sessions SET changed_files_json = CAST(X'5B22FF61222C22FE61225D' AS TEXT)
            WHERE id = (SELECT MIN(id) FROM sessions)`),
      ],
      [
        1,
        "raw oversized",
        () =>
          this.onSession((id) =>
            this.write(id, "changed_files_json", JSON.stringify(Array.from({ length: 2_001 }, (_, i) => `m${i}`))),
          ),
      ],
      [2, "raw status", () => this.onSession((id) => this.write(id, "verification_json", this.pick(RAW_STATUS)))],
      [
        1,
        "raw instant",
        () =>
          // A graph page refuses to make a cursor of it.
          !this.reads &&
          this.onSession((id) => {
            // The product's trigger refuses it, as an older database's row was never asked.
            const { sql } = all<{ sql: string }>(
              this.db,
              "SELECT sql FROM sqlite_master WHERE name = 'trg_instant_sessions_update'",
            )[0]!;
            this.db.exec("DROP TRIGGER trg_instant_sessions_update");
            this.write(id, "completed_at", this.pick(["2026-01-01", "2026-01-01T00:00:00Z", "soon"]));
            this.db.exec(sql);
          }),
      ],
      [
        1,
        "raw move",
        () =>
          this.onSession((id) => {
            this.db.exec("PRAGMA foreign_keys = OFF");
            this.write(id, "project_id", this.pick(this.projects).id);
            this.db.exec("PRAGMA foreign_keys = ON");
          }),
      ],
      [1, "reset", () => runImmediateTransaction(this.db, () => resetProjection(this.db, this.projection))],
      [1, "new version", () => void (this.projection = this.make((this.version += 1)))],
      [
        1,
        "older build",
        () => {
          const stored = all<{ version: number }>(this.db, "SELECT version FROM projection_state")[0]?.version;
          if (stored !== this.version || this.reads) return false;
          const older = this.make(this.version - 1);
          const before = JSON.stringify(pathTables(this.db));
          slice(this.db, older, "changes");
          slice(this.db, older, "walk");
          assert.equal(JSON.stringify(pathTables(this.db)), before, "an older build wrote");
          return true;
        },
      ],
      [
        2,
        "failed slice",
        () => {
          // A crash between two statements of a slice: everything of it is rolled back.
          let left = this.next(6);
          const broken: ProjectionDefinition = {
            ...this.projection,
            onDifference: (...given) => {
              const unfinished = this.projection.onDifference!(...given);
              if ((left -= 1) < 0) throw new Error("planted crash");
              return unfinished;
            },
          };
          try {
            slice(this.db, broken, this.pick(["changes", "walk"]), 5);
          } catch (error) {
            if ((error as Error).message !== "planted crash") throw error;
          }
        },
      ],
      [
        1,
        "reopen",
        () => {
          this.store.close();
          this.opened = openStore(this.opened.directory);
        },
      ],
    ];
  }
}

const HISTORIES = 13;
const STEPS = 200;
/** Every kind of step must have run, so that the comparisons were not of an empty world. */
const KINDS = [
  "finalize",
  "files",
  "void",
  "restore",
  "delete session",
  "delete project",
  "imported",
  "handoff import",
  "raw oversized",
  "raw instant",
  "older build",
  "failed slice",
  "new version",
];

/** 2,600 steps of one kind of history: `bits` of hash, in the time zone the caller has set. */
export function runHistories(bits: 3 | 48): { checks: number; missing: string[] } {
  const counts: Record<string, number> = {};
  let checks = 0;
  for (let seed = 0; seed < HISTORIES; seed += 1) {
    const history = new History(seed * 2 + (bits === 3 ? 1 : 0), bits);
    try {
      for (let step = 0; step < STEPS; step += 1) history.step();
      history.finish();
    } finally {
      history.close();
    }
    for (const [kind, n] of Object.entries(history.counts)) counts[kind] = (counts[kind] ?? 0) + n;
    checks += history.checks;
  }
  return { checks, missing: KINDS.filter((kind) => !counts[kind]) };
}

/** A project whose three to five Sessions all changed `files`, settled: random steps seldom leave one without a gap. */
export function addSharedFiles({ store, db, directory }: Opened, next: (n: number) => number, files: string[]) {
  const root = join(directory, "shared-files");
  mkdirSync(root);
  const { id } = store.addProject("shared-files", root);
  store.updateProject(id, { status: "tracked" });
  const sessions = 3 + next(3);
  for (let index = 0; index < sessions; index += 1) {
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `shared-${index}`,
      title: "Synthetic",
      summary: "Synthetic.",
      changedFiles: [...files, ...(next(2) ? [`only-${index}.ts`] : [])],
      verification: { status: "passed" },
    });
  }
  settle(db, SESSION_PATHS);
  return { id, root, sessions };
}

/** `count` histories of `steps` steps from `seed` on, with `reads` called after each step and once settled. */
export function runReadHistories(
  { seed, count, steps }: { seed: number; count: number; steps: number },
  reads: (opened: Opened, next: (n: number) => number, settled: boolean) => void,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (let at = seed; at < seed + count; at += 1) {
    const history = new History(at, 48, reads);
    try {
      for (let step = 0; step < steps; step += 1) history.step();
      history.deleteOneProject();
      history.finish();
    } catch (error) {
      throw new Error(`history ${at}: ${(error as Error).message}`, { cause: error });
    } finally {
      history.close();
    }
    for (const [kind, n] of Object.entries(history.counts)) counts[kind] = (counts[kind] ?? 0) + n;
  }
  return counts;
}
