import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isProjectionCurrent, type ProjectionDefinition } from "../../packages/storage/src/projector/projector.js";
import {
  initialSweepState,
  startSweep,
  SWEEP_IDLE_MS,
  sweepTick,
  type SweepState,
  type SweepWorld,
} from "../../packages/storage/src/projector/sweep.js";
import { setImmediateTransactionGate } from "../../packages/storage/src/sqlite-transaction.js";
import { DatabaseSchemaChangedError } from "../../packages/storage/src/schema-write-gate.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import {
  addGroup,
  addItem,
  addRef,
  all,
  F,
  openToy,
  queue,
  rebuilt,
  run,
  S,
  stored,
} from "../helpers/projector-toy.js";

const ROOT = resolve(import.meta.dirname, "../..");
const WORKER = join(ROOT, "tests/helpers/sweep-worker.ts");
const loader = pathToFileURL(createRequire(join(ROOT, "apps/server/package.json")).resolve("tsx/esm")).href;

const directories: string[] = [];
const connections: DatabaseSync[] = [];
const stops: Array<() => void> = [];
const children: ChildProcess[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const db of connections.splice(0)) db.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function file(): { path: string; db: DatabaseSync } {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-sweep-"));
  directories.push(directory);
  const path = join(directory, "toy.sqlite");
  const db = openToy(path);
  db.exec("PRAGMA busy_timeout = 4321");
  connections.push(db);
  return { path, db };
}

function open(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout = 4321");
  connections.push(db);
  return db;
}

function sweep(db: DatabaseSync, projections: readonly ProjectionDefinition[] = [F]): () => void {
  const stop = startSweep(db, projections);
  stops.push(stop);
  return stop;
}

/** Fake timers over the sweep's clock. */
const clock = () => vi.useFakeTimers();
const pass = (ms: number) => vi.advanceTimersByTime(ms);
/** Long enough for a sweep that has work to finish it, short of the next idle look. */
const drain = () => pass(SWEEP_IDLE_MS - 100);

function backlog(db: DatabaseSync, count: number): void {
  for (let i = 0; i < count; i += 1) {
    addItem(db, `i${i}`);
    addRef(db, `r${i}`, `i${i}`, "x", 1);
  }
}

const done = (db: DatabaseSync, projection: ProjectionDefinition = F) =>
  isProjectionCurrent(db, projection) && JSON.stringify(stored(db).cites) === JSON.stringify(rebuilt(db).cites);

/** The statements run on any connection from now on. */
function statements(): string[] {
  const seen: string[] = [];
  for (const method of ["get", "all", "run"] as const) {
    const real = StatementSync.prototype[method] as (this: StatementSync, ...values: unknown[]) => unknown;
    vi.spyOn(StatementSync.prototype, method).mockImplementation(function (this: StatementSync, ...values: unknown[]) {
      seen.push(this.sourceSQL.replace(/\s+/g, " ").trim());
      return real.apply(this, values) as never;
    });
  }
  return seen;
}
const SIGNAL = "SELECT (SELECT data_version FROM pragma_data_version) AS dataVersion, total_changes() AS changes";

describe("sweep: the pure step", () => {
  /** A made-up world: items left to do, a clock and a signal that move only when the test moves them. */
  function world(items: number[] = []) {
    const w: SweepWorld & { time: number; value: number; items: number[]; looks: number; onLook?: () => void } = {
      time: 0,
      value: 0,
      items,
      looks: 0,
      now: () => w.time,
      inTransaction: () => false,
      signal: () => `${w.value}`,
      look: () => {
        w.looks += 1;
        const found = [...w.items];
        w.onLook?.();
        return found;
      },
      run: () => ({ busy: false, units: 1 }),
    };
    return w;
  }
  const step = (state: SweepState, w: SweepWorld): SweepState => {
    const next = sweepTick(state, w);
    if (next === "stop") throw new Error("stopped");
    return next;
  };

  it("a slice does not end the pending state: a backlog is worked through with no other commit", () => {
    const w = world();
    const items = [0];
    let left = 3;
    w.look = () => (left > 0 ? items : []);
    w.run = () => {
      left -= 1;
      return { busy: false, units: 1 };
    };
    let state = initialSweepState(0);
    for (let i = 0; i < 4; i += 1) state = step(state, w);
    expect(left).toBe(0);
    expect(state.pending).toBe(false);
  });

  it("the signal is recorded before the look, so a commit between them is looked at again", () => {
    const w = world();
    w.onLook = () => {
      w.value = 1;
    };
    let state = step(initialSweepState(0), w);
    expect(state.pending).toBe(false);
    w.onLook = undefined;
    state = step(state, w);
    expect(w.looks).toBe(2);
    // And with nothing new it does not look.
    step(state, w);
    expect(w.looks).toBe(2);
  });

  it("every item failing in turn slows to T, and one success returns to the gap", () => {
    const w = world([0, 2]);
    let broken = true;
    w.run = () => {
      if (broken) throw Object.assign(new Error("disk"), { errcode: 10 });
      return { busy: false, units: 1 };
    };
    let state = step(initialSweepState(0), w);
    expect([state.fails, state.at]).toEqual([1, 20]);
    state = step(state, w);
    expect([state.fails, state.at]).toEqual([2, SWEEP_IDLE_MS]);
    broken = false;
    state = step(state, w);
    expect([state.fails, state.at]).toEqual([0, 20]);
  });

  it("a busy slice or look is not a failure, keeps the work pending and moves past the item", () => {
    const busy = Object.assign(new Error("locked"), { errcode: 5 });
    const w = world([0, 2]);
    w.run = () => ({ busy: true });
    let state = step(initialSweepState(0), w);
    expect([state.pending, state.fails, state.turn]).toEqual([true, 0, 1]);
    w.look = () => {
      throw busy;
    };
    state = step(state, w);
    expect([state.pending, state.fails]).toEqual([true, 0]);
    w.signal = () => {
      throw busy;
    };
    expect(step(state, w)).toMatchObject({ pending: true, fails: 0 });
  });

  it.each([
    ["the last lock hold", 100, 100],
    ["at most T when the clock jumps during a slice", 8 * 3_600_000, SWEEP_IDLE_MS],
  ])("the gap is %s", (_name, held, gap) => {
    const w = world([1]);
    w.run = () => {
      w.time += held;
      return { busy: false, units: 1 };
    };
    const state = step(initialSweepState(0), w);
    expect([state.hold, state.at - w.time]).toEqual([held, gap]);
    w.inTransaction = () => true;
    expect(step(state, w).at - w.time).toBe(gap);
  });

  it("another process upgraded the schema: stop", () => {
    const w = world([0]);
    w.run = () => {
      throw new DatabaseSchemaChangedError();
    };
    expect(sweepTick(initialSweepState(0), w)).toBe("stop");
  });
});

describe("sweep over a database", () => {
  it("opening takes up a backlog with no write and no read by anyone", () => {
    const { db, path } = file();
    backlog(db, 3);
    clock();
    sweep(open(path));
    drain();
    expect(done(db)).toBe(true);
  });

  it("a busy slice is taken up again when the holder rolls back, with no commit after", () => {
    const { db, path } = file();
    backlog(db, 3);
    const holder = open(path);
    holder.exec("BEGIN IMMEDIATE");
    const mine = open(path);
    clock();
    sweep(mine);
    drain();
    expect(isProjectionCurrent(db, F)).toBe(false);
    holder.exec("ROLLBACK");
    drain();
    expect(done(db)).toBe(true);
    expect(all(mine, "PRAGMA busy_timeout")).toEqual([{ timeout: 4321 }]);
  });

  it("opened while another holds the write lock: it does not wait for the lock and tries again", async () => {
    const { db, path } = file();
    backlog(db, 3);
    const holder = open(path);
    holder.exec("BEGIN IMMEDIATE");
    const mine = open(path);
    // A tick that waited would hold the event loop, so the release below would come this much later.
    mine.exec("PRAGMA busy_timeout = 10000");
    const started = performance.now();
    sweep(mine);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(isProjectionCurrent(db, F)).toBe(false);
    holder.exec("ROLLBACK");
    await vi.waitFor(() => expect(done(db)).toBe(true), { timeout: 5_000, interval: 50 });
  });

  it("a commit of another connection that leaves is applied within T of an idle sweep", () => {
    const { db, path } = file();
    clock();
    sweep(open(path));
    drain();
    const writer = open(path);
    backlog(writer, 2);
    writer.close();
    connections.splice(connections.indexOf(writer), 1);
    pass(SWEEP_IDLE_MS + 100);
    expect(done(db)).toBe(true);
  });

  it("an autocommit write on the sweep's own connection is applied, with no wake-up", () => {
    const { db, path } = file();
    const mine = open(path);
    clock();
    sweep(mine);
    drain();
    pass(SWEEP_IDLE_MS);
    backlog(mine, 2);
    pass(SWEEP_IDLE_MS + 100);
    expect(done(db)).toBe(true);
  });

  it("a projection whose slices fail with SQLite's error does not hold the other back", () => {
    const { db, path } = file();
    backlog(db, 3);
    addItem(db, "g1");
    const broken: ProjectionDefinition = {
      ...S,
      derive: (source) => {
        source.prepare("SELECT * FROM planted_failure");
        return { rows: { toy_labels: [] } };
      },
    };
    clock();
    sweep(open(path), [broken, F]);
    pass(3 * SWEEP_IDLE_MS);
    expect(done(db)).toBe(true);
    expect(isProjectionCurrent(db, broken)).toBe(false);
  });

  it("fairness: a slice cut short by its time budget still reaches the row at place k within 2 * ceil((k + 1) / B)", () => {
    const { db } = file();
    clock();
    // The sweep's budget is 50 ms and an owner costs 20, so B = 3 owners end a slice, far below its 500.
    const B = 3;
    const slow = (projection: ProjectionDefinition): ProjectionDefinition => ({
      ...projection,
      derive: (on, owner) => {
        vi.setSystemTime(Date.now() + 20);
        return projection.derive(on, owner);
      },
    });
    const projection = slow(S);
    addGroup(db, "g", "one");
    addGroup(db, "h", "one");
    for (let i = 0; i < 60; i += 1) addItem(db, `walked${String(i).padStart(2, "0")}`, "g");
    const stop = sweep(db, [projection]);
    while (!isProjectionCurrent(db, projection)) vi.advanceTimersToNextTimer();
    stop();

    // A group walk of 60 owners stands beside the queue, so the sweep takes turns.
    run(db, "UPDATE toy_groups SET label = 'two' WHERE id = 'g'");
    sweep(db, [projection]);
    while (all(db, "SELECT 1 FROM projection_walks").length === 0) vi.advanceTimersToNextTimer();
    const k = 7;
    for (let i = 0; i <= k; i += 1) addItem(db, `queued${i}`, "h");
    const last = `queued${k}`;
    let ticks = 0;
    while (all(db, "SELECT 1 FROM toy_labels WHERE item = ?", last).length === 0) {
      addItem(db, `later${ticks}`, "h");
      vi.advanceTimersToNextTimer();
      ticks += 1;
    }
    expect(ticks).toBeLessThanOrEqual(2 * Math.ceil((k + 1) / B));
    // One slice of 500 would hold them all: the budget cut it, and the walk was running all along.
    expect(ticks).toBeGreaterThan(2);
    expect(all(db, "SELECT 1 FROM projection_walks")).toHaveLength(1);
  });

  it("two builds on one file: the stored version only rises and both go idle", () => {
    const { db, path } = file();
    backlog(db, 3);
    const newer = { ...F, version: 2 };
    const versions: number[] = [];
    const note = () =>
      versions.push(...all<{ version: number }>(db, "SELECT version FROM projection_state").map((r) => r.version));
    clock();
    sweep(open(path), [F]);
    sweep(open(path), [newer]);
    for (let i = 0; i < 40; i += 1) {
      pass(50);
      note();
    }
    pass(3 * SWEEP_IDLE_MS);
    note();
    expect(versions).toEqual([...versions].sort((a, b) => a - b));
    expect(versions.at(-1)).toBe(2);
    const seen = statements();
    pass(SWEEP_IDLE_MS);
    expect(new Set(seen)).toEqual(new Set([SIGNAL]));
  });

  it("the build that may not write a projection looks once after a write and reads nothing while idle", () => {
    const { db, path } = file();
    run(db, "INSERT INTO projection_state (name, version, last_revision) VALUES ('f', 2, 0)");
    backlog(db, 2);
    clock();
    sweep(open(path), [F]);
    drain();
    const seen = statements();
    pass(3 * SWEEP_IDLE_MS);
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set([SIGNAL]));
    expect(all(db, "SELECT version FROM projection_state")).toEqual([{ version: 2 }]);
  });

  it("with no projection, deleted queue rows are reclaimed and then only the signal is read", () => {
    const { db, path } = file();
    backlog(db, 2);
    run(db, "DELETE FROM toy_items");
    expect(queue(db).filter((row) => row.endsWith(" delete"))).toHaveLength(2);
    clock();
    sweep(open(path), []);
    drain();
    expect(queue(db).filter((row) => !row.endsWith(" upsert"))).toEqual([]);
    const seen = statements();
    pass(3 * SWEEP_IDLE_MS);
    expect(new Set(seen)).toEqual(new Set([SIGNAL]));
    expect(seen).toHaveLength(3);
  });

  it("a tick inside a foreground transaction does nothing to it", () => {
    const { db, path } = file();
    backlog(db, 2);
    const mine = open(path);
    clock();
    sweep(mine);
    mine.exec("BEGIN IMMEDIATE");
    const seen = statements();
    pass(SWEEP_IDLE_MS);
    expect(seen).toEqual([]);
    mine.exec("COMMIT");
    drain();
    expect(done(db)).toBe(true);
  });

  it("stopped, it ticks no more", () => {
    const { db, path } = file();
    clock();
    const stop = sweep(open(path));
    stop();
    backlog(db, 2);
    const seen = statements();
    pass(3 * SWEEP_IDLE_MS);
    expect(seen).toEqual([]);
  });

  it("a slice refused by the schema gate ends the ticks", () => {
    const { db, path } = file();
    backlog(db, 2);
    const mine = open(path);
    setImmediateTransactionGate(mine, () => {
      throw new DatabaseSchemaChangedError();
    });
    clock();
    sweep(mine);
    pass(100);
    const seen = statements();
    pass(3 * SWEEP_IDLE_MS);
    expect(seen).toEqual([]);
  });

  it("a store runs the sweep until it closes", () => {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-sweep-store-"));
    directories.push(directory);
    const path = join(directory, "store.sqlite");
    clock();
    const store = new WorkIntelligenceStore(path, { backup: { directory: join(directory, "backups") } });
    store.startProjectionSweep();
    // Started again, it is still one sweep.
    store.startProjectionSweep();
    drain();
    const seen = statements();
    pass(3 * SWEEP_IDLE_MS);
    expect(seen.filter((sql) => sql === SIGNAL)).toHaveLength(3);
    store.close();
    seen.length = 0;
    pass(3 * SWEEP_IDLE_MS);
    expect(seen).toEqual([]);
  });
});

describe("sweep across processes", () => {
  function worker(mode: string, path: string) {
    const child = spawn(process.execPath, ["--import", loader, WORKER, mode, path], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    children.push(child);
    const exited = new Promise<number | null>((done) => child.once("exit", done));
    const lines: string[] = [];
    const waiting: Array<(line: string) => void> = [];
    createInterface({ input: child.stdout! }).on("line", (line) => {
      const next = waiting.shift();
      if (next) next(line);
      else lines.push(line);
    });
    return {
      child,
      exited,
      line: () => new Promise<string>((done) => (lines.length ? done(lines.shift()!) : waiting.push(done))),
    };
  }

  it("processes: one sweeper is killed in a slice and the other finishes its work", async () => {
    const { path, db } = file();
    backlog(db, 4);
    const doomed = worker("slow", path);
    expect(await doomed.line()).toBe("deriving");
    const mine = open(path);
    sweep(mine);
    expect(done(db)).toBe(false);
    doomed.child.kill("SIGKILL");
    await doomed.exited;
    await vi.waitFor(() => expect(done(db)).toBe(true), { timeout: 15_000, interval: 50 });
  });

  it("processes: a running sweep does not keep its process alive", async () => {
    const { path } = file();
    const idle = worker("idle", path);
    expect(await idle.line()).toBe("started");
    expect(await idle.exited).toBe(0);
  });
});
