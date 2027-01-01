import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { isDatabaseBusyError, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { withoutBusyWait } from "../../packages/storage/src/sqlite-transaction.js";
import {
  type CheckpointMode,
  CHECKPOINT_MODES,
  createRandom,
  describeError,
  eventSummary,
  expectedEventCount,
  idempotencyKey,
  paddingFor,
  type Role,
  SWEEPING_WRITERS,
} from "./stress-support.js";
import { addAndDelete, queueBacklog } from "./stress-churn.js";
import { followQueue, measureEventLoop, measureHolds, SampleSet } from "./stress-samples.js";
import { STRESS_PROJECTIONS } from "./stress-projection.js";
import { betweenPolls } from "../helpers/waits.js";

type Message = { type: string; [key: string]: unknown };

interface WorkerConfig {
  databasePath: string;
  projectRoot: string;
  churnRoot: string;
  seed: number;
  writer?: number;
  startSeq?: number;
  snapshotDirectory?: string;
  /** False for a control run: no process of it runs a sweep, and there is no projection to read. */
  advance: boolean;
}

interface CheckpointRow {
  busy: number;
  log: number;
  checkpointed: number;
}

interface CheckpointTries {
  retryMs: number;
  withinMs: number;
}

interface Counters {
  ops: number;
  busy: number;
  otherErrors: number;
  extra: Record<string, number>;
}

const BUSY_TIMEOUT_MS = 5000;
const CHECKPOINT_RETRY_MS = 50;
/** The readers are waiting and the writers hold the lock most of the time: try again as soon as one may have let go. */
const RESET_RETRY_MS = 2;
const REQUEST_EVERY_MS = 20;
const EVENT_LOOP_EVERY_MS = 10;
const OBSERVE_EVERY_MS = 10;
const counters: Counters = { ops: 0, busy: 0, otherErrors: 0, extra: {} };
const samples = new SampleSet();
let stopping = false;
/** A writer's own write is running: whatever else takes the write lock in these processes is a projection's slice. */
let writing = false;
const inbox: Message[] = [];
const waiting: Array<{ types: string[]; resolve: (message: Message) => void }> = [];

function send(message: Message): void {
  process.send?.(message);
}

function log(text: string): void {
  send({ type: "log", text });
}

function fail(error: unknown, context: string): void {
  counters.otherErrors += 1;
  log(`UNEXPECTED ${context}: ${describeError(error)}`);
  send({ type: "fatal", context, error: describeError(error) });
}

function recordFailure(error: unknown, context: string): void {
  if (isDatabaseBusyError(error)) {
    counters.busy += 1;
    log(`busy during ${context}`);
  } else fail(error, context);
}

process.on("message", (message: Message) => {
  if (message.type === "stop") stopping = true;
  const index = waiting.findIndex((entry) => entry.types.includes(message.type));
  if (index >= 0) waiting.splice(index, 1)[0]?.resolve(message);
  else inbox.push(message);
});

function receive(...types: string[]): Promise<Message> {
  const index = inbox.findIndex((message) => types.includes(message.type));
  if (index >= 0) return Promise.resolve(inbox.splice(index, 1)[0] as Message);
  return new Promise((resolve) => waiting.push({ types, resolve }));
}

const restAsked = (): boolean => inbox.some((message) => message.type === "rest");

/** Called with no transaction open: a rest that was asked for is taken here, until the parent says to go on. */
async function restIfAsked(): Promise<void> {
  if (!restAsked()) return;
  await receive("rest");
  send({ type: "rested" });
  await receive("resume", "stop");
}

function reportStats(): void {
  send({ type: "stats", ...counters, samples: samples.take() });
}

function writeOne(store: WorkIntelligenceStore, config: WorkerConfig, writer: number, seq: number): string {
  const count = expectedEventCount(writer, seq);
  const result = store.finalizeSession({
    projectRoot: config.projectRoot,
    idempotencyKey: idempotencyKey(writer, seq),
    title: `Stress write ${writer}/${seq}`,
    summary: `Synthetic stress session writer ${writer} seq ${seq}. ${paddingFor(config.seed, writer, seq)}`.trim(),
    workSummary: {
      outcomes: [`Stress outcome ${writer}/${seq}`],
      scope: [],
      decisions: [],
      verification: [],
      nextSteps: [],
    },
    changedFiles: [],
    verification: { status: "passed" },
    // Supplied so the store does not spawn git for every write; the stress is about SQLite, not about git.
    git: { branch: "stress" },
    events: Array.from({ length: count }, (_unused, index) => ({
      type: "note" as const,
      summary: eventSummary(writer, seq, index),
      details: { writer, seq, index },
    })),
  });
  return result.outcome;
}

async function openStore(databasePath: string): Promise<WorkIntelligenceStore | undefined> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return new WorkIntelligenceStore(databasePath);
    } catch (error) {
      recordFailure(error, "open store");
      if (!isDatabaseBusyError(error) || attempt >= 5) return undefined;
    }
  }
}

function measuredWrite(store: WorkIntelligenceStore, config: WorkerConfig, writer: number, seq: number): string {
  writing = true;
  try {
    return samples.time("foregroundWrite", () => writeOne(store, config, writer, seq));
  } finally {
    writing = false;
  }
}

function measureOwnHolds(store: WorkIntelligenceStore): void {
  measureHolds(store.databaseHandle, samples, () => (writing ? "foregroundHold" : "advanceHold"));
}

function startSweep(store: WorkIntelligenceStore, config: WorkerConfig): void {
  if (config.advance) store.startProjectionSweep(STRESS_PROJECTIONS);
}

/** "go" for write N+1 follows the ack of N, so at most one committed write is ever unacknowledged. */
async function runWriter(config: WorkerConfig): Promise<void> {
  const writer = config.writer ?? 0;
  let seq = config.startSeq ?? 1;
  const store = await openStore(config.databasePath);
  if (!store) return;
  measureOwnHolds(store);
  if (writer < SWEEPING_WRITERS) startSweep(store, config);
  send({ type: "ready" });
  try {
    for (;;) {
      const message = await receive("go", "stop");
      if (message.type === "stop") break;
      for (let attempt = 0; ; attempt += 1) {
        try {
          const outcome = measuredWrite(store, config, writer, seq);
          counters.ops += 1;
          // A search catches the index up with the writes so far: index writes beside the other writers.
          if (seq % 10 === 0) store.search("stress");
          send({ type: "ack", writer, seq, outcome });
          break;
        } catch (error) {
          recordFailure(error, `write ${writer}/${seq}`);
          if (!isDatabaseBusyError(error) || attempt >= 20) {
            send({ type: "ack-failed", writer, seq });
            return;
          }
          await betweenPolls(5);
        }
      }
      seq += 1;
    }
  } finally {
    store.close();
  }
}

/** Runs the sweep and nothing else until told to stop; the open IPC channel keeps the process alive. */
async function runSweeper(config: WorkerConfig): Promise<void> {
  const store = await openStore(config.databasePath);
  if (!store) return;
  try {
    measureOwnHolds(store);
    startSweep(store, config);
    send({ type: "ready" });
    await receive("stop");
  } finally {
    store.close();
  }
}

/** Deletions, and every third time a backlog of more than one slice; it runs no sweep. */
async function runChurner(config: WorkerConfig): Promise<void> {
  const random = createRandom(config.seed ^ 0x5005);
  const store = await openStore(config.databasePath);
  if (!store) return;
  send({ type: "ready" });
  try {
    for (let round = 0; !stopping; round += 1) {
      await restIfAsked();
      try {
        if (round % 3 === 0) queueBacklog(store.databaseHandle, `round ${round}`);
        else addAndDelete(store, config.churnRoot, `round-${round}`);
        counters.ops += 1;
      } catch (error) {
        recordFailure(error, `churn round ${round}`);
      }
      await sleep(400 + Math.floor(random() * 600));
    }
  } finally {
    store.close();
  }
}

/**
 * The API's thread: a sweep and requests on one event loop. Requests are due at fixed times whatever the thread does,
 * and read what no projection serves, so that they are the same work with and without projections.
 */
async function runApi(config: WorkerConfig): Promise<void> {
  const store = await openStore(config.databasePath);
  if (!store) return;
  measureOwnHolds(store);
  startSweep(store, config);
  send({ type: "ready" });
  const stopMeasuring = measureEventLoop(samples, EVENT_LOOP_EVERY_MS);
  try {
    for (let due = performance.now(); !stopping; due += REQUEST_EVERY_MS) {
      await sleep(Math.max(0, due - performance.now()));
      try {
        store.listSessionsByCursor({}, { limit: 20 });
        samples.record("request", performance.now() - due);
        counters.ops += 1;
      } catch (error) {
        recordFailure(error, "request");
      }
    }
  } finally {
    stopMeasuring();
    store.close();
  }
}

async function runObserver(config: WorkerConfig): Promise<void> {
  const db = new DatabaseSync(config.databasePath, { readOnly: true });
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  const look = followQueue(db, samples);
  send({ type: "ready" });
  try {
    while (!stopping) {
      await restIfAsked();
      try {
        look();
        counters.ops += 1;
      } catch (error) {
        recordFailure(error, "observe");
      }
      await sleep(OBSERVE_EVERY_MS);
    }
  } finally {
    db.close();
  }
}

async function runLongReader(config: WorkerConfig): Promise<void> {
  const random = createRandom(config.seed ^ 0x1001);
  const db = new DatabaseSync(config.databasePath, { readOnly: true });
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  send({ type: "ready" });
  try {
    while (!stopping) {
      await restIfAsked();
      try {
        db.exec("BEGIN");
        db.prepare("SELECT COUNT(*) AS total FROM sessions").get();
        const holdUntil = Date.now() + 300 + Math.floor(random() * 900);
        while (!stopping && !restAsked() && Date.now() < holdUntil) {
          // The read snapshot stays pinned while later queries run against it.
          db.prepare("SELECT COUNT(*) AS total FROM work_events").get();
          counters.ops += 1;
          await betweenPolls(25);
        }
        counters.extra.transactions = (counters.extra.transactions ?? 0) + 1;
      } catch (error) {
        recordFailure(error, "long read");
      } finally {
        if (db.isTransaction) db.exec("COMMIT");
      }
      await sleep(Math.floor(random() * 30));
    }
  } finally {
    db.close();
  }
}

async function runShortReader(config: WorkerConfig): Promise<void> {
  const random = createRandom(config.seed ^ 0x2002);
  const db = new DatabaseSync(config.databasePath, { readOnly: true });
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  send({ type: "ready" });
  try {
    while (!stopping) {
      await restIfAsked();
      try {
        db.prepare("SELECT id, title FROM sessions ORDER BY created_at DESC LIMIT 5").all();
        db.prepare("SELECT COUNT(*) AS total FROM sessions").get();
        counters.ops += 1;
      } catch (error) {
        recordFailure(error, "short read");
      }
      await sleep(Math.floor(random() * 6));
    }
  } finally {
    db.close();
  }
}

/** As the product empties the WAL (`emptyWalInTime`): no try waits, and nothing is held between the tries. */
async function checkpointInTime(
  db: DatabaseSync,
  mode: CheckpointMode,
  { retryMs, withinMs }: CheckpointTries,
): Promise<CheckpointRow> {
  const deadline = performance.now() + withinMs;
  for (;;) {
    const row = withoutBusyWait(db, () => db.prepare(`PRAGMA wal_checkpoint(${mode})`).get()) as CheckpointRow;
    if (!row.busy || stopping || performance.now() >= deadline) return row;
    await sleep(retryMs);
  }
}

/** Whether the checkpoint finished. */
async function reportCheckpoint(db: DatabaseSync, mode: CheckpointMode, tries: CheckpointTries): Promise<boolean> {
  try {
    const row = await checkpointInTime(db, mode, tries);
    counters.ops += 1;
    send({
      type: "checkpoint",
      mode,
      busy: Number(row.busy),
      log: Number(row.log),
      checkpointed: Number(row.checkpointed),
    });
    return !row.busy;
  } catch (error) {
    if (isDatabaseBusyError(error)) send({ type: "checkpoint", mode, thrownBusy: true });
    recordFailure(error, `checkpoint ${mode}`);
    return false;
  }
}

async function runCheckpointer(config: WorkerConfig): Promise<void> {
  const random = createRandom(config.seed ^ 0x3003);
  const db = new DatabaseSync(config.databasePath);
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  send({ type: "ready" });
  let round = 0;
  try {
    while (!stopping) {
      const mode = CHECKPOINT_MODES[round % CHECKPOINT_MODES.length] ?? "PASSIVE";
      round += 1;
      await reportCheckpoint(db, mode, { retryMs: CHECKPOINT_RETRY_MS, withinMs: BUSY_TIMEOUT_MS });
      await sleep(30 + Math.floor(random() * 250));
    }
  } finally {
    db.close();
  }
}

/** Checkpoints only when the parent asks, while the readers rest (`ReaderRests`). */
async function runResetter(config: WorkerConfig): Promise<void> {
  const db = new DatabaseSync(config.databasePath);
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  send({ type: "ready" });
  try {
    for (;;) {
      const message = await receive("reset", "stop");
      if (message.type === "stop") break;
      const withinMs = Number(message.withinMs ?? Infinity);
      const finished = await reportCheckpoint(db, message.mode as CheckpointMode, {
        retryMs: RESET_RETRY_MS,
        withinMs,
      });
      send({ type: "reset-done", finished });
    }
  } finally {
    db.close();
  }
}

async function runSnapshotter(config: WorkerConfig): Promise<void> {
  const random = createRandom(config.seed ^ 0x4004);
  const db = new DatabaseSync(config.databasePath, { readOnly: true });
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  send({ type: "ready" });
  let index = 0;
  try {
    while (!stopping) {
      await sleep(800 + Math.floor(random() * 1200));
      if (stopping) break;
      index += 1;
      const target = join(config.snapshotDirectory ?? "", `snapshot-${String(index).padStart(3, "0")}.sqlite`);
      send({ type: "snapshot-begin-request", index });
      if ((await receive("snapshot-begin", "stop")).type === "stop") break;
      try {
        db.prepare("VACUUM INTO ?").run(target);
        counters.ops += 1;
        send({ type: "snapshot-end", index, path: target });
      } catch (error) {
        send({ type: "snapshot-failed", index });
        recordFailure(error, "VACUUM INTO");
      }
    }
  } finally {
    db.close();
  }
}

const ROLES: Record<Role, (config: WorkerConfig) => Promise<void>> = {
  writer: runWriter,
  sweeper: runSweeper,
  "reader-long": runLongReader,
  "reader-short": runShortReader,
  checkpointer: runCheckpointer,
  resetter: runResetter,
  snapshotter: runSnapshotter,
  churner: runChurner,
  api: runApi,
  observer: runObserver,
};

async function main(): Promise<void> {
  const [role, rawConfig] = process.argv.slice(2) as [Role, string];
  const config = JSON.parse(rawConfig) as WorkerConfig;
  process.env.WI_STRESS_ROLE = role === "writer" ? `writer-${config.writer ?? 0}` : role;
  const statsTimer = setInterval(reportStats, 1000);
  try {
    await ROLES[role](config);
  } catch (error) {
    fail(error, `${role} crashed`);
  } finally {
    clearInterval(statsTimer);
  }
  send({ type: "final", ...counters, samples: samples.take() });
}

await main();
// Closing the channel flushes the last message and lets the process end on its own.
process.disconnect();
