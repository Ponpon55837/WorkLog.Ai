import { mkdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { assessSqliteWalResetFix } from "@work-intelligence/shared/sqlite-version";
import {
  initializeWorkIntelligenceDatabase,
  PROJECTIONS,
  rebuildProjections,
  restoreDatabase,
} from "../../packages/storage/src/index.js";
import { BarrierSandbox, REPOSITORY_ROOT, type Waiter } from "../helpers/old-writer-barrier.js";
import {
  CHECKPOINT_MODES,
  createRandom,
  expectedEventCount,
  fingerprintDatabase,
  readStressRows,
  RESTORE_EXCLUDED_TABLES,
  type Role,
  WRITER_COUNT,
  type CheckpointMode,
  RESET_MODES,
} from "./stress-support.js";
import { checkInvariants, dumpProjections, readProgress, STRESS_PROJECTIONS } from "./stress-projection.js";
import { deletedRowsLeftWithDisabled, releaseLockIntoSilence } from "./stress-churn.js";
import { placementOf, runArm } from "./stress-placement.js";
import { ReaderRests } from "./stress-rest.js";
import { type Samples, SampleSet } from "./stress-samples.js";
import { prepareDatabase, removeTree, spawnRole } from "./stress-sandbox.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { betweenPolls } from "../helpers/waits.js";

// Gate: writers may throw at most max(5, ceil(2% of their ops)) SQLITE_BUSY after the 5 s busy_timeout, everyone else none; the checkpoint `busy` flag is report-only.
// The checkpointer tries again instead of waiting, as the product does (`emptyWalInTime`; tests/storage/wal-truncation.test.ts): a checkpoint that waits for a reader holds the write lock for as long as a writer may wait, and the gate would count the checkpointer.
// WI_SQLITE_STRESS_SECONDS sets the load duration (default 45); WI_SQLITE_STRESS_SEED (default random, printed) reproduces the plan, not the exact kill moments.

const MIN_DURATION_SECONDS = 3;
const DURATION_SECONDS = parseDurationSeconds(process.env.WI_SQLITE_STRESS_SECONDS);
const SEED = process.env.WI_SQLITE_STRESS_SEED
  ? Number(process.env.WI_SQLITE_STRESS_SEED) >>> 0
  : Math.floor(Math.random() * 2 ** 32);
/** Hard time box: the watchdog fires first (with diagnostics), vitest's own timeout stays beyond it. */
const WATCHDOG_MS = (DURATION_SECONDS + 150) * 1000;
const TEST_TIMEOUT_MS = (DURATION_SECONDS + 240) * 1000;
const RESULT_FILE = join(REPOSITORY_ROOT, "perf-results", `sqlite-stress-${process.platform}.json`);
const PLACEMENT_FILE = join(REPOSITORY_ROOT, "perf-results", `sqlite-stress-placement-${process.platform}.json`);
/** Each of the two runs of the placement measurement. */
const ARM_SECONDS = Math.min(10, Math.max(3, Math.round(DURATION_SECONDS / 4)));
const LOG_LINES = 25;
const BUSY_GATE = { writerFraction: 0.02, writerFloor: 5 };
/** How long the sweeper alone may take to apply what is left once every writer has ended. */
const DRAIN_MS = 30_000;
/** How long a sweep may take to drop one deleted queue row while other projections are turned off. */
const DISABLED_RECLAIM_MS = 10_000;
/** Who reads through a connection of its own and rests for a WAL reset; a snapshot under way is waited out instead. */
const RESTING_ROLES: readonly Role[] = ["reader-long", "reader-short", "observer"];

type Message = { type: string; [key: string]: unknown };

interface Stats {
  ops: number;
  busy: number;
  otherErrors: number;
  extra: Record<string, number>;
}

interface Handle {
  name: string;
  role: Role;
  writer?: number;
  waiter: Waiter;
  log: string[];
  stats: Stats;
  closed: Promise<void>;
  finalReceived: boolean;
}

interface SnapshotRecord {
  index: number;
  path: string;
  before: number[];
  after?: number[];
}

interface CheckpointStat {
  calls: number;
  completed: number;
  busyFlagged: number;
  thrownBusy: number;
  fullyCheckpointed: number;
  partial: number;
  logFramesTotal: number;
  logFramesMax: number;
  checkpointedFramesTotal: number;
}

interface BusyGate {
  writerLimit: number;
  writerBusy: number;
  writerOps: number;
  writerFraction: number;
  writerFloor: number;
  otherRolesBusy: {
    sweeper: number;
    readerLong: number;
    readerShort: number;
    checkpointer: number;
    resetter: number;
    snapshotter: number;
    api: number;
    observer: number;
  };
  passed: boolean;
}

interface KillRecord {
  writer: number;
  lastAckedSeq: number;
  inFlight: "committed" | "absent";
}

function parseDurationSeconds(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 45;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < MIN_DURATION_SECONDS) {
    throw new Error(
      `WI_SQLITE_STRESS_SECONDS must be a number >= ${MIN_DURATION_SECONDS} (got "${raw}"); the kill plan needs at least ${MIN_DURATION_SECONDS} s.`,
    );
  }
  return value;
}

function redactPaths(text: string): string {
  return text
    .replace(/file:\/\/[^\s)'"]*/gi, "<path>")
    .replace(/\\\\[^\s\\/)'"]+[\\/][^\s)'"]*/g, "<path>")
    .replace(/\b[A-Za-z]:[\\/][^\s)'"]*/g, "<path>")
    .replace(/(^|[\s(='"])\/(?:[^\s/)'"]+\/)*[^\s/)'"]*/g, "$1<path>");
}

function redactedFailure(failure: unknown): string {
  const text = String((failure as Error)?.message ?? failure);
  return redactPaths(text.split("\n")[0] ?? "").slice(0, 500);
}

function emptyStats(): Stats {
  return { ops: 0, busy: 0, otherErrors: 0, extra: {} };
}

function emptyCheckpointStat(): CheckpointStat {
  return {
    calls: 0,
    completed: 0,
    busyFlagged: 0,
    thrownBusy: 0,
    fullyCheckpointed: 0,
    partial: 0,
    logFramesTotal: 0,
    logFramesMax: 0,
    checkpointedFramesTotal: 0,
  };
}

function countCheckpoint(stat: CheckpointStat, message: Message): void {
  stat.calls += 1;
  if (message.thrownBusy) {
    stat.thrownBusy += 1;
    return;
  }
  const log = Number(message.log);
  const done = Number(message.checkpointed);
  if (message.busy) stat.busyFlagged += 1;
  else stat.completed += 1;
  if (log === done) stat.fullyCheckpointed += 1;
  else stat.partial += 1;
  stat.logFramesTotal += Math.max(0, log);
  stat.logFramesMax = Math.max(stat.logFramesMax, log);
  stat.checkpointedFramesTotal += Math.max(0, done);
}

function integrityResult(db: DatabaseSync): string {
  const rows = db.prepare("PRAGMA integrity_check").all() as Array<{ integrity_check: string }>;
  return rows.map((row) => row.integrity_check).join("; ");
}

function assertConsistent(db: DatabaseSync, label: string, options: { fts: boolean }): void {
  expect(integrityResult(db), `${label}: PRAGMA integrity_check`).toBe("ok");
  expect(db.prepare("PRAGMA foreign_key_check").all(), `${label}: PRAGMA foreign_key_check`).toEqual([]);
  if (!options.fts) return;
  const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'").all() as Array<{
    name: string;
    sql: string | null;
  }>;
  // The parenthesis leaves out an `fts5vocab` view of an index, which is read-only and has nothing of its own to check.
  const ftsTables = tables.filter((table) => /USING\s+fts5\s*\(/i.test(table.sql ?? "")).map((table) => table.name);
  expect(ftsTables.sort(), `${label}: the FTS5 tables`).toEqual(["search_fts", "session_text_fts"]);
  for (const name of ftsTables) {
    // Throws "database disk image is malformed" when the FTS index disagrees with itself.
    db.exec(`INSERT INTO "${name}"("${name}") VALUES('integrity-check')`);
  }
}

function assertPrefixes(db: DatabaseSync, label: string, low: number[], high: number[]): number[] {
  const rows = readStressRows(db);
  expect(rows.foreign, `${label}: sessions that are not stress writes`).toBe(0);
  const counts: number[] = [];
  for (let writer = 0; writer < WRITER_COUNT; writer += 1) {
    const seqs = rows.bySeq[writer] ?? new Map<number, number>();
    const k = seqs.size;
    counts.push(k);
    for (let seq = 1; seq <= k; seq += 1) {
      expect(seqs.has(seq), `${label}: writer ${writer} is missing seq ${seq} of ${k} (gap)`).toBe(true);
      expect(seqs.get(seq), `${label}: writer ${writer} seq ${seq} has torn events`).toBe(
        expectedEventCount(writer, seq),
      );
    }
    expect(k, `${label}: writer ${writer} has ${k} rows, below its acked mark ${low[writer]}`).toBeGreaterThanOrEqual(
      low[writer] ?? 0,
    );
    expect(k, `${label}: writer ${writer} has ${k} rows, above its upper mark ${high[writer]}`).toBeLessThanOrEqual(
      high[writer] ?? 0,
    );
  }
  return counts;
}

async function withDatabase<T>(path: string, operation: (db: DatabaseSync) => T | Promise<T>): Promise<T> {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    return await operation(db);
  } finally {
    db.close();
  }
}

/** The queue lets go of deleted rows whether some of the projections or all of them are disabled. */
async function assertReclaimedWhileDisabled(databasePath: string): Promise<void> {
  for (const running of [PROJECTIONS, []]) {
    const left = await withDatabase(databasePath, (db) =>
      deletedRowsLeftWithDisabled(db, STRESS_PROJECTIONS, running, DISABLED_RECLAIM_MS),
    );
    expect(left, `deleted queue rows held with ${running.length} of the projections running`).toBe(0);
  }
}

describe("SQLite WAL multi-process stress (DT-07)", () => {
  it(
    "keeps the database consistent under concurrent writers, readers, checkpoints, snapshots and SIGKILLs",
    async () => {
      const sandbox = new BarrierSandbox();
      const snapshotDirectory = join(sandbox.root, "snapshots");
      mkdirSync(snapshotDirectory, { recursive: true });
      const handles: Handle[] = [];
      const highWater: number[] = Array.from({ length: WRITER_COUNT }, () => 0);
      const snapshots: SnapshotRecord[] = [];
      const checkpoints = Object.fromEntries(CHECKPOINT_MODES.map((mode) => [mode, emptyCheckpointStat()])) as Record<
        CheckpointMode,
        CheckpointStat
      >;
      const kills: KillRecord[] = [];
      let sweeperKills = 0;
      let sweeperHandle: Handle | undefined;
      let coveredTotal = 0;
      let projection = { advancedDuringLoad: 0, pendingAtStop: 0 };
      const samples = new SampleSet();
      const fatals: string[] = [];
      const killPending = new Set<number>();
      const writing = new Set<number>();
      const writerHandle = new Map<number, Handle>();
      const killTasks: Array<Promise<void>> = [];
      let stopping = false;
      let loadStartedAt = 0;
      let loadSeconds = 0;
      let failure: unknown;
      let finalReport: object | undefined;
      /** The acknowledged rows found by each check that followed a rest of the readers. */
      const checkedAfterRest: number[] = [];
      const waitersOf = (...roles: Role[]): Waiter[] =>
        handles.filter((handle) => roles.includes(handle.role)).map((handle) => handle.waiter);
      const rests = new ReaderRests(
        () => waitersOf(...RESTING_ROLES),
        () => waitersOf("resetter")[0]!,
        () => waitersOf("churner"),
        checkAfterRest,
      );
      const sharedRandom = createRandom(SEED);
      const writerRandom = Array.from({ length: WRITER_COUNT }, (_unused, writer) =>
        createRandom(SEED ^ ((writer + 1) * 977)),
      );

      const sqlite = new DatabaseSync(":memory:");
      const sqliteVersion = (sqlite.prepare("SELECT sqlite_version() AS v").get() as { v: string }).v;
      sqlite.close();
      const assessment = assessSqliteWalResetFix(sqliteVersion);
      console.log(
        `[sqlite-stress] seed=${SEED} duration=${DURATION_SECONDS}s platform=${process.platform} node=${process.versions.node} ` +
          `sqlite_version()=${sqliteVersion} walResetFixed=${!assessment.affected}` +
          `${assessment.fixedIn ? ` (fix on this line: ${assessment.fixedIn})` : ""} recognized=${assessment.recognized}`,
      );

      let dumped = false;
      function dumpDiagnostics(reason: string): void {
        if (dumped) return;
        dumped = true;
        const lines = [`[sqlite-stress] WATCHDOG: ${reason}`, `seed=${SEED} high-water=${highWater.join(",")}`];
        for (const handle of handles) {
          lines.push(
            `--- ${handle.name} (pid ${handle.waiter.child.pid}, exit=${handle.waiter.child.exitCode ?? "running"}) last log lines:`,
            ...handle.log.slice(-LOG_LINES),
            `stderr: ${handle.waiter.stderr().split("\n").slice(-LOG_LINES).join(" | ")}`,
          );
        }
        console.error(lines.join("\n"));
      }

      let rejectWatchdog: (error: Error) => void = () => undefined;
      const watchdogFired = new Promise<never>((_resolve, reject) => (rejectWatchdog = reject));
      const watchdog = setTimeout(() => {
        const reason = `no completion after ${WATCHDOG_MS / 1000}s`;
        dumpDiagnostics(reason);
        for (const handle of handles) {
          handle.waiter.markKilled();
          handle.waiter.child.kill("SIGKILL");
        }
        rejectWatchdog(new Error(`Stress watchdog: ${reason}; see the dumped process logs.`));
      }, WATCHDOG_MS);

      function spawn(role: Role, name: string, config: Record<string, unknown>, writer?: number): Handle {
        const waiter = spawnRole(sandbox, role, { seed: SEED, advance: true, ...config });
        const handle: Handle = {
          name,
          role,
          writer,
          waiter,
          log: [],
          stats: emptyStats(),
          finalReceived: false,
          // 'disconnect' comes after every IPC message was delivered; 'exit' after the process ended.
          closed: Promise.all([
            new Promise<void>((resolve) => waiter.child.once("disconnect", () => resolve())),
            waiter.exited,
          ]).then(() => undefined),
        };
        handles.push(handle);
        waiter.child.on("message", (message: Message) => onMessage(handle, message));
        waiter.child.stderr?.on("data", (chunk: Buffer) => handle.log.push(`stderr: ${chunk.toString().trim()}`));
        return handle;
      }

      function onMessage(handle: Handle, message: Message): void {
        switch (message.type) {
          case "log":
            handle.log.push(String(message.text));
            if (handle.log.length > 200) handle.log.splice(0, 100);
            break;
          case "stats":
          case "final": {
            samples.add(message.samples as Samples);
            handle.stats = {
              ops: Number(message.ops),
              busy: Number(message.busy),
              otherErrors: Number(message.otherErrors),
              extra: (message.extra as Record<string, number>) ?? {},
            };
            handle.log.push(
              `${String(message.type)} ops=${handle.stats.ops} busy=${handle.stats.busy} errors=${handle.stats.otherErrors}`,
            );
            if (message.type === "final") handle.finalReceived = true;
            break;
          }
          case "fatal":
            fatals.push(`${handle.name}: ${String(message.context)}: ${String(message.error)}`);
            break;
          case "ack-failed":
            fatals.push(`${handle.name}: write ${String(message.seq)} failed permanently`);
            break;
          case "ack": {
            const writer = Number(message.writer);
            const seq = Number(message.seq);
            if (seq !== (highWater[writer] ?? 0) + 1)
              fatals.push(`${handle.name}: ack ${seq} after ${highWater[writer]}`);
            highWater[writer] = seq;
            writing.delete(writer);
            rests.countWrite();
            dispatch(writer);
            break;
          }
          case "checkpoint":
            countCheckpoint(checkpoints[message.mode as CheckpointMode], message);
            break;
          case "snapshot-begin-request":
            snapshots.push({ index: Number(message.index), path: "", before: [...highWater] });
            handle.waiter.send({ type: "snapshot-begin", index: message.index });
            break;
          case "snapshot-end": {
            const record = snapshots.find((entry) => entry.index === Number(message.index));
            if (record) {
              record.path = String(message.path);
              // The writers run in lock step with this process, so at most one committed write per writer is still
              // unacknowledged here: the snapshot holds at most highWater + 1 rows of each writer.
              record.after = highWater.map((seq) => seq + 1);
            }
            break;
          }
          case "snapshot-failed": {
            const index = snapshots.findIndex((entry) => entry.index === Number(message.index));
            if (index >= 0) snapshots.splice(index, 1);
            break;
          }
          default:
            break;
        }
      }

      function dispatch(writer: number): void {
        if (stopping) return;
        const random = writerRandom[writer] ?? sharedRandom;
        const think = random() < 0.6 ? 0 : 1 + Math.floor(random() * 6);
        const handle = writerHandle.get(writer);
        if (!handle) return;
        const send = (): void => {
          if (stopping || writerHandle.get(writer) !== handle || handle.waiter.killed) return;
          writing.add(writer);
          if (killPending.delete(writer)) {
            // Kill within ~15 ms of the write starting, so it often lands inside the transaction.
            handle.waiter.send({ type: "go" });
            const jitter = Math.floor(sharedRandom() * 150) / 10;
            killTasks.push(killAndRespawn(writer, handle, jitter));
          } else handle.waiter.send({ type: "go" });
        };
        void rests.writersTurn.then(() => (think === 0 ? send() : setTimeout(send, think)));
      }

      /**
       * A writer whose write is running or waiting for a lock (a slow disk can hold one for seconds)
       * would never reach its next write in time, so it is killed now: that is also a kill inside a write.
       */
      function planKill(writer: number): void {
        if (stopping) return;
        const handle = writerHandle.get(writer);
        if (handle && writing.has(writer) && !handle.waiter.killed) {
          killTasks.push(killAndRespawn(writer, handle, 0));
        } else killPending.add(writer);
      }

      function assertInvariants(db: DatabaseSync, label: string): void {
        const { covered, ...violations } = checkInvariants(db);
        coveredTotal += covered;
        expect(violations, `${label}: projection invariants I1-I4, violating rows (seed ${SEED})`).toEqual({
          prefix: 0,
          ahead: 0,
          aggregate: 0,
          claimed: 0,
        });
      }

      function withReadOnly<T>(path: string, operation: (db: DatabaseSync) => T): T {
        const db = new DatabaseSync(path, { readOnly: true });
        try {
          db.exec("PRAGMA busy_timeout = 5000");
          return operation(db);
        } finally {
          db.close();
        }
      }

      /** The writers go on meanwhile, so each may have one committed write that is not acknowledged yet. */
      function checkAfterRest(): void {
        const label = `after a rest of the readers (seed ${SEED})`;
        withReadOnly(sandbox.databasePath, (db) => {
          assertInvariants(db, label);
          const counts = assertPrefixes(
            db,
            label,
            highWater,
            highWater.map((seq) => seq + 1),
          );
          checkedAfterRest.push(counts.reduce((sum, count) => sum + count, 0));
        });
      }

      async function killSweeper(): Promise<void> {
        const handle = sweeperHandle;
        if (stopping || !handle || handle.waiter.killed) return;
        handle.waiter.markKilled();
        handle.waiter.child.kill("SIGKILL");
        await handle.closed;
        withReadOnly(sandbox.databasePath, (db) => assertInvariants(db, "after killing the sweeper"));
        sweeperKills += 1;
        // Also when stopping: the drain needs a sweeper.
        sweeperHandle = spawn("sweeper", `sweeper-incarnation-${sweeperKills}`, {});
        await sweeperHandle.waiter.waitFor("ready");
      }

      async function stopHandles(selected: readonly Handle[]): Promise<void> {
        for (const handle of selected) {
          if (handle.waiter.child.exitCode === null && handle.waiter.child.signalCode === null) {
            handle.waiter.send({ type: "stop" });
          }
        }
        await Promise.all(selected.map((handle) => handle.closed));
      }

      /** Polls with a read-only connection, so that nothing but the sweeper touches the database. */
      async function drain(): Promise<void> {
        const deadline = Date.now() + DRAIN_MS;
        for (;;) {
          const { pending } = withReadOnly(sandbox.databasePath, readProgress);
          if (pending === 0) return;
          if (Date.now() > deadline) break;
          await betweenPolls(100);
        }
        expect(
          withReadOnly(sandbox.databasePath, readProgress).pending,
          `queue rows and walks left ${DRAIN_MS / 1000}s after the writers ended (seed ${SEED})`,
        ).toBe(0);
      }

      async function killAndRespawn(writer: number, handle: Handle, delayMs: number): Promise<void> {
        await sleep(delayMs);
        if (handle.waiter.killed) return;
        // Marked first so IPC to this child that races the kill is ignored instead of emitting an unhandled 'error'.
        handle.waiter.markKilled();
        writing.delete(writer);
        handle.waiter.child.kill("SIGKILL");
        await handle.closed;
        const lastAcked = highWater[writer] ?? 0;
        const db = new DatabaseSync(sandbox.databasePath, { readOnly: true });
        let inFlight: KillRecord["inFlight"];
        try {
          db.exec("PRAGMA busy_timeout = 5000");
          const seqs = readStressRows(db).bySeq[writer] ?? new Map<number, number>();
          for (const seq of seqs.keys()) {
            expect(
              seq,
              `writer ${writer} killed: row for unacked seq ${seq} beyond the one in-flight write`,
            ).toBeLessThanOrEqual(lastAcked + 1);
          }
          const events = seqs.get(lastAcked + 1);
          if (events === undefined) inFlight = "absent";
          else {
            expect(events, `writer ${writer} killed: in-flight seq ${lastAcked + 1} is torn`).toBe(
              expectedEventCount(writer, lastAcked + 1),
            );
            inFlight = "committed";
          }
        } finally {
          db.close();
        }
        kills.push({ writer, lastAckedSeq: lastAcked, inFlight });
        withReadOnly(sandbox.databasePath, (check) => assertInvariants(check, `after killing writer ${writer}`));
        if (stopping && inFlight === "absent") return;
        const next = spawn(
          "writer",
          `writer-${writer}-incarnation-${kills.length}`,
          { writer, startSeq: lastAcked + 1 },
          writer,
        );
        writerHandle.set(writer, next);
        await next.waiter.waitFor("ready");
        if (!stopping) {
          dispatch(writer);
          return;
        }
        next.waiter.send({ type: "go" });
        const deadline = Date.now() + 30_000;
        while ((highWater[writer] ?? 0) < lastAcked + 1) {
          if (fatals.length > 0 || next.waiter.child.exitCode !== null) break;
          if (Date.now() > deadline)
            throw new Error(`writer ${writer}: the retry of committed seq ${lastAcked + 1} was never acked`);
          await betweenPolls(10);
        }
        expect(highWater[writer], `writer ${writer}: retried committed seq ${lastAcked + 1} acked exactly once`).toBe(
          lastAcked + 1,
        );
      }

      try {
        await Promise.race([
          watchdogFired,
          (async () => {
            prepareDatabase(sandbox, { advance: true });
            const checkpointAtStart = withReadOnly(sandbox.databasePath, readProgress).checkpoint;

            for (let writer = 0; writer < WRITER_COUNT; writer += 1) {
              const handle = spawn("writer", `writer-${writer}`, { writer, startSeq: 1 }, writer);
              writerHandle.set(writer, handle);
            }
            sweeperHandle = spawn("sweeper", "sweeper", {});
            spawn("reader-long", "reader-long", {});
            spawn("reader-short", "reader-short", {});
            spawn("checkpointer", "checkpointer", {});
            spawn("resetter", "resetter", {});
            spawn("snapshotter", "snapshotter", { snapshotDirectory });
            spawn("churner", "churner", {});
            spawn("api", "api", {});
            spawn("observer", "observer", {});
            await Promise.all(handles.map((handle) => handle.waiter.waitFor("ready")));

            const killCount = Math.max(3, Math.round(DURATION_SECONDS / 4));
            // The first kill is always in the first half so even the minimum run schedules (and consumes) at least one.
            const killPlan = Array.from({ length: killCount }, (_unused, index) => ({
              at: (0.1 + sharedRandom() * (index === 0 ? 0.4 : 0.8)) * DURATION_SECONDS * 1000,
              writer: Math.floor(sharedRandom() * WRITER_COUNT),
            }));
            // The sweeper has kills of its own, beside the writers', one for every four of theirs.
            const sweeperKillPlan = Array.from(
              { length: Math.ceil(killCount / 4) },
              () => (0.1 + sharedRandom() * 0.4) * DURATION_SECONDS * 1000,
            );
            loadStartedAt = Date.now();
            for (const planned of killPlan) setTimeout(() => planKill(planned.writer), planned.at);
            let sweeperKilling = Promise.resolve();
            for (const at of sweeperKillPlan.sort((a, b) => a - b)) {
              setTimeout(() => {
                sweeperKilling = sweeperKilling.then(killSweeper);
                killTasks.push(sweeperKilling);
              }, at);
            }
            for (let writer = 0; writer < WRITER_COUNT; writer += 1) dispatch(writer);

            await new Promise<void>((resolve) => {
              const tick = setInterval(() => {
                if (Date.now() - loadStartedAt >= DURATION_SECONDS * 1000 || fatals.length > 0) {
                  clearInterval(tick);
                  resolve();
                }
              }, 100);
            });
            stopping = true;
            loadSeconds = (Date.now() - loadStartedAt) / 1000;
            await Promise.all(killTasks);
            await rests.close();
            await stopHandles(handles.filter((handle) => handle.role !== "sweeper"));
            const atStop = withReadOnly(sandbox.databasePath, readProgress);
            projection = {
              advancedDuringLoad: atStop.checkpoint - checkpointAtStart,
              pendingAtStop: atStop.pending,
            };
            await withDatabase(sandbox.databasePath, releaseLockIntoSilence);
            withReadOnly(sandbox.databasePath, (db) => assertInvariants(db, "behind, with the lock just released"));
            await drain();
            await stopHandles(handles.filter((handle) => handle.role === "sweeper"));
            for (const handle of handles) {
              const state = handle.waiter.child.signalCode ? "killed" : "exited";
              if (state === "exited") expect(handle.finalReceived, `${handle.name} sent its final report`).toBe(true);
            }
            expect(fatals, "worker failures other than SQLITE_BUSY").toEqual([]);
            expect(
              handles.flatMap((handle) => handle.waiter.ipcErrors().map((error) => `${handle.name}: ${error}`)),
              "IPC errors to workers that were not killed on purpose",
            ).toEqual([]);
            expect(kills.length, "SIGKILL coverage: at least one writer was killed").toBeGreaterThan(0);
          })(),
        ]);

        const acked = [...highWater];
        const live = new DatabaseSync(sandbox.databasePath);
        let walBytes = -1;
        try {
          live.exec("PRAGMA busy_timeout = 5000");
          assertConsistent(live, "final database", { fts: true });
          assertPrefixes(live, "final database", acked, acked);
          assertInvariants(live, "final database");
          const checkpoint = live.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as { busy: number };
          expect(checkpoint.busy, "final TRUNCATE checkpoint was not blocked").toBe(0);
        } finally {
          live.close();
        }
        const walPath = `${sandbox.databasePath}-wal`;
        walBytes = existsSync(walPath) ? statSync(walPath).size : 0;
        expect(walBytes, "-wal file after the final TRUNCATE checkpoint with every connection closed").toBe(0);

        const complete = snapshots.filter((entry) => entry.path && entry.after).sort((a, b) => a.index - b.index);
        expect(complete.length, "at least one snapshot completed").toBeGreaterThan(0);
        for (const snapshot of complete) {
          const db = new DatabaseSync(snapshot.path, { readOnly: true });
          try {
            assertConsistent(db, `snapshot ${snapshot.index}`, { fts: false });
            assertPrefixes(db, `snapshot ${snapshot.index}`, snapshot.before, snapshot.after ?? []);
            assertInvariants(db, `snapshot ${snapshot.index}`);
          } finally {
            db.close();
          }
        }
        expect(
          coveredTotal,
          `Sessions at or below the checkpoint over all invariant checks (seed ${SEED})`,
        ).toBeGreaterThan(0);

        const toRestore = [
          ...new Set([complete[0], complete[Math.floor(complete.length / 2)], complete[complete.length - 1]]),
        ];
        const restored: Array<{ snapshot: number; tables: number; rows: number }> = [];
        for (const snapshot of toRestore) {
          if (!snapshot) continue;
          const target = join(sandbox.root, `restored-${snapshot.index}`, "work-intelligence.sqlite");
          mkdirSync(dirname(target), { recursive: true });
          const result = restoreDatabase({
            source: snapshot.path,
            databasePath: target,
            upgradeAllowedAt: databaseName(target),
            initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
            backup: { directory: join(sandbox.root, `restored-${snapshot.index}`, "backups") },
          });
          const source = new DatabaseSync(snapshot.path, { readOnly: true });
          const copy = new DatabaseSync(target);
          try {
            const expected = fingerprintDatabase(source);
            const actual = fingerprintDatabase(copy);
            expect(Object.keys(expected).length, "fingerprinted tables").toBeGreaterThan(5);
            expect(
              actual,
              `restored snapshot ${snapshot.index} fingerprint (excluding ${RESTORE_EXCLUDED_TABLES.join(", ")})`,
            ).toEqual(expected);
            const revisions = (db: DatabaseSync): { database_id: string; data_revision: number } =>
              db.prepare("SELECT database_id, data_revision FROM change_revisions WHERE singleton = 1").get() as {
                database_id: string;
                data_revision: number;
              };
            expect(revisions(copy).database_id).not.toBe(revisions(source).database_id);
            expect(revisions(copy).data_revision).toBeGreaterThan(revisions(source).data_revision);
            assertConsistent(copy, `restored snapshot ${snapshot.index}`, { fts: true });
            expect(
              copy.prepare("SELECT COUNT(*) AS n FROM projection_state").get(),
              `restored snapshot ${snapshot.index}: projections are to be built again`,
            ).toEqual({ n: 0 });
            expect(result.sessions).toBe(
              readStressRows(source).bySeq.reduce((sum, seqs) => sum + seqs.size, readStressRows(source).churn),
            );
            restored.push({
              snapshot: snapshot.index,
              tables: Object.keys(actual).length,
              rows: Object.values(actual).reduce((sum, table) => sum + table.rows, 0),
            });
          } finally {
            source.close();
            copy.close();
          }
        }

        // A4: what the slices built under load equals what a rebuild from the facts gives.
        const underLoad = withReadOnly(sandbox.databasePath, dumpProjections);
        rebuildProjections({ databasePath: sandbox.databasePath, projections: STRESS_PROJECTIONS });
        expect(
          withReadOnly(sandbox.databasePath, dumpProjections),
          `projection tables after a rebuild (seed ${SEED})`,
        ).toEqual(underLoad);

        await assertReclaimedWhileDisabled(sandbox.databasePath);

        const sum = (role: Role, pick: (stats: Stats) => number): number =>
          handles.filter((handle) => handle.role === role).reduce((total, handle) => total + pick(handle.stats), 0);
        const writes = acked.reduce((total, seq) => total + seq, 0);
        const roleReport = (role: Role, ops: number) => ({
          processes: handles.filter((handle) => handle.role === role).length,
          ops,
          opsPerSecond: Number((ops / loadSeconds).toFixed(1)),
          busy: sum(role, (stats) => stats.busy),
          otherErrors: sum(role, (stats) => stats.otherErrors),
        });
        const writerBusy = sum("writer", (stats) => stats.busy) + sum("churner", (stats) => stats.busy);
        const otherRolesBusy = {
          sweeper: sum("sweeper", (stats) => stats.busy),
          readerLong: sum("reader-long", (stats) => stats.busy),
          readerShort: sum("reader-short", (stats) => stats.busy),
          checkpointer: sum("checkpointer", (stats) => stats.busy),
          resetter: sum("resetter", (stats) => stats.busy),
          snapshotter: sum("snapshotter", (stats) => stats.busy),
          api: sum("api", (stats) => stats.busy),
          observer: sum("observer", (stats) => stats.busy),
        };
        const writerLimit = Math.max(BUSY_GATE.writerFloor, Math.ceil(BUSY_GATE.writerFraction * writes));
        const busyGate: BusyGate = {
          writerLimit,
          writerBusy,
          writerOps: writes,
          writerFraction: BUSY_GATE.writerFraction,
          writerFloor: BUSY_GATE.writerFloor,
          otherRolesBusy,
          passed: writerBusy <= writerLimit && Object.values(otherRolesBusy).every((count) => count === 0),
        };
        const report = {
          ticket: "DT-07",
          platform: process.platform,
          arch: process.arch,
          nodeVersion: process.versions.node,
          sqliteVersion,
          walResetFixed: !assessment.affected,
          walResetAssessment: assessment,
          seed: SEED,
          configuredDurationSeconds: DURATION_SECONDS,
          loadSeconds: Number(loadSeconds.toFixed(2)),
          roles: {
            writer: { ...roleReport("writer", writes), ackedPerWriter: acked },
            // A sweeper has no operations to count; what its sweep did is under `projection`.
            sweeper: {
              processes: handles.filter((handle) => handle.role === "sweeper").length,
              busy: sum("sweeper", (stats) => stats.busy),
              otherErrors: sum("sweeper", (stats) => stats.otherErrors),
            },
            readerLong: {
              ...roleReport(
                "reader-long",
                sum("reader-long", (stats) => stats.ops),
              ),
              transactions: sum("reader-long", (stats) => stats.extra.transactions ?? 0),
            },
            readerShort: roleReport(
              "reader-short",
              sum("reader-short", (stats) => stats.ops),
            ),
            checkpointer: roleReport(
              "checkpointer",
              sum("checkpointer", (stats) => stats.ops),
            ),
            snapshotter: roleReport(
              "snapshotter",
              sum("snapshotter", (stats) => stats.ops),
            ),
            churner: roleReport(
              "churner",
              sum("churner", (stats) => stats.ops),
            ),
          },
          projection,
          measuredMs: samples.report(),
          checkpoints,
          walResets: { rests: rests.rests, writesWhileResting: rests.writesWhileResting, heldFor: rests.heldFor },
          snapshots: { count: complete.length, verified: complete.length, restoredAndCompared: restored },
          restoreFingerprintExcludedTables: [...RESTORE_EXCLUDED_TABLES],
          kills: {
            count: kills.length,
            sweeper: sweeperKills,
            inFlightCommitted: kills.filter((kill) => kill.inFlight === "committed").length,
            inFlightAbsent: kills.filter((kill) => kill.inFlight === "absent").length,
          },
          busyGate,
          finalWalBytes: walBytes,
          note: "Busy counts of a SIGKILLed process cover only what it reported before dying (stats are sent once a second). busyGate counts thrown SQLITE_BUSY only; the checkpoint busy flag is report-only.",
          passed: busyGate.passed,
        };
        finalReport = report;
        console.log(`[sqlite-stress] result ${JSON.stringify(report)}`);
        // The result file is written first, so a failed gate still leaves its numbers behind.
        writeResult(report);
        expect(
          writerBusy,
          `thrown SQLITE_BUSY in writers: ${writerBusy} of ${writes} ops, limit ${writerLimit} (max(${BUSY_GATE.writerFloor}, ceil(${BUSY_GATE.writerFraction * 100}%)))`,
        ).toBeLessThanOrEqual(writerLimit);
        expect(
          otherRolesBusy,
          "thrown SQLITE_BUSY in the sweeper, readers, checkpointer, resetter, snapshotter, API and observer (none allowed)",
        ).toEqual({
          sweeper: 0,
          readerLong: 0,
          readerShort: 0,
          checkpointer: 0,
          resetter: 0,
          snapshotter: 0,
          api: 0,
          observer: 0,
        });
        expect(
          CHECKPOINT_MODES.filter((mode) => checkpoints[mode].completed === 0),
          `checkpoint modes that never completed under the load (seed ${SEED})`,
        ).toEqual([]);
        expect(rests.rests, `rests of the readers (seed ${SEED})`).toBeGreaterThan(0);
        expect(checkedAfterRest.length, "rests followed by a check of the data and the queue").toBe(rests.rests);
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        clearTimeout(watchdog);
        stopping = true;
        await sandbox.stopAll();
        if (failure && finalReport) {
          writeResult({ ...finalReport, passed: false, failure: redactedFailure(failure) });
          dumpDiagnostics(`test failed: ${String((failure as Error)?.message ?? failure).slice(0, 300)}`);
        } else if (failure) {
          writeResult({
            ticket: "DT-07",
            platform: process.platform,
            sqliteVersion,
            walResetFixed: !assessment.affected,
            seed: SEED,
            configuredDurationSeconds: DURATION_SECONDS,
            passed: false,
            failure: redactedFailure(failure),
            kills: kills.length,
            highWater,
          });
          dumpDiagnostics(`test failed: ${String((failure as Error)?.message ?? failure).slice(0, 300)}`);
        }
        removeTree(sandbox.root);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it("finishes each mode against a writer that never leaves the lock free, once the writers are held", async () => {
    const sandbox = new BarrierSandbox();
    try {
      await withDatabase(sandbox.databasePath, async (db) => {
        db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (x)");
        const resetter = spawnRole(sandbox, "resetter", { seed: SEED, advance: false });
        const rows: Array<Pick<Message, "mode" | "busy">> = [];
        resetter.child.on("message", ({ type, mode, busy }: Message) => {
          if (type === "checkpoint") rows.push({ mode, busy });
        });
        await resetter.waitFor("ready");
        const rests = new ReaderRests(
          () => [],
          () => resetter,
          () => [],
          () => undefined,
          200,
        );
        const takeLock = (): void => db.exec("BEGIN IMMEDIATE; INSERT INTO t VALUES (1)");
        takeLock();
        while (!rests.resting) rests.countWrite();
        for (const [index] of RESET_MODES.entries()) {
          while (rests.heldFor.length <= index && rests.rests === 0) await betweenPolls(5);
          db.exec("COMMIT");
          await rests.writersTurn;
          takeLock();
        }
        db.exec("COMMIT");
        await rests.close();
        expect(rows).toEqual(RESET_MODES.flatMap((mode) => [1, 0].map((busy) => ({ mode, busy }))));
      });
    } finally {
      await sandbox.stopAll();
      removeTree(sandbox.root);
    }
  });

  it(
    "measures what the projections cost the thread that answers requests, beside a load without them",
    async () => {
      const arms = new Map<boolean, Awaited<ReturnType<typeof runArm>>>();
      // Which one goes first follows the seed, so that a machine that warms up does not favour one over many runs.
      for (const advance of SEED % 2 === 0 ? [true, false] : [false, true]) {
        arms.set(advance, await runArm({ seed: SEED, seconds: ARM_SECONDS, advance }));
      }
      const advancing = arms.get(true)!;
      const control = arms.get(false)!;
      const placement = placementOf(advancing, control);
      const report = { seed: SEED, seconds: ARM_SECONDS, placement, advancing, control };
      console.log(`[sqlite-stress] placement ${JSON.stringify(report)}`);
      writeResult(report, PLACEMENT_FILE);
      expect([...advancing.fatals, ...control.fatals], "worker failures other than SQLITE_BUSY").toEqual([]);
      expect(advancing.measures.advanceHold?.count ?? 0, "slices of the run with projections").toBeGreaterThan(0);
      expect(control.measures.advanceHold, "slices of the control run").toBeUndefined();
    },
    TEST_TIMEOUT_MS,
  );
});

function writeResult(report: object, file = RESULT_FILE): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
}
