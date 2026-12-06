// Two-process scenarios for the WAL size limit (#672), shared by the bench (built store) and the fast test (source store).
import { fork } from "node:child_process";
import { mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { performance } from "node:perf_hooks";

export const MIB = 1024 * 1024;

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

export function walBytes(databasePath) {
  try {
    return statSync(`${databasePath}-wal`).size;
  } catch {
    return 0;
  }
}

export function isBusyError(error) {
  const code = Number(error?.errcode) & 0xff;
  return code === SQLITE_BUSY || code === SQLITE_LOCKED;
}

function round(value, digits = 2) {
  return Number(value.toFixed(digits));
}

/** Forks the peer process; each call resolves once the peer has done it. */
export function startPeer() {
  const child = fork(fileURLToPath(new URL("./wal-peer.mjs", import.meta.url)), [], {
    execArgv: ["--no-warnings"],
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const waiting = new Map();
  let sequence = 0;
  child.on("message", (message) => {
    const resolve = waiting.get(message.id);
    waiting.delete(message.id);
    resolve?.(message);
  });
  return {
    async call(op, extra = {}) {
      const id = ++sequence;
      const reply = await new Promise((resolve) => {
        waiting.set(id, resolve);
        child.send({ ...extra, op, id });
      });
      if (reply.error) throw new Error(`peer ${op}: ${reply.error}`);
    },
    stop() {
      child.kill();
    },
  };
}

function checkpointFrames(database) {
  const row = database.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
  return { busy: row.busy, totalFrames: row.log, backfilledFrames: row.checkpointed };
}

/** One synthetic project in a fresh store, and a write that finalizes one ordinary Session in it. */
export function openWriter(Store, directory, name) {
  const databasePath = join(directory, `${name}.sqlite`);
  const root = join(directory, `${name}-project`);
  mkdirSync(root, { recursive: true });
  const store = new Store(databasePath);
  const project = store.addProject(`WAL ${name}`, root);
  store.updateProject(project.id, { status: "tracked" });
  let count = 0;
  const finalize = () => {
    count += 1;
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `wal-${name}-${count}`,
      title: `WAL write ${count}`,
      summary: "Synthetic write after a large transaction.",
      changedFiles: [`src/wal/file-${count}.ts`],
      verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    });
    if (result.outcome !== "finalized") throw new Error(`finalize: ${result.outcome}`);
  };
  finalize();
  return { store, databasePath, finalize };
}

/**
 * The #672 acceptance: one transaction of `bigMiB` MiB on a configured connection while another process has the file
 * open. "idle": the peer only has its connection open, and the next write must leave the WAL within the limit.
 * "reader": the peer holds a read snapshot across the large commit; after it lets go, the second write must.
 */
export async function largeTransactionScenario({ Store, directory, bigMiB, limitBytes, peerHolds, writerLimit }) {
  const name = `${peerHolds ? "reader" : "idle"}${writerLimit === undefined ? "" : `-limit-${writerLimit}`}`;
  const writer = openWriter(Store, directory, name);
  const database = writer.store.databaseHandle;
  // Only a control run overrides the setting, to show the scenario fails without it.
  if (writerLimit !== undefined) database.exec(`PRAGMA journal_size_limit = ${writerLimit}`);
  const peer = startPeer();
  const result = { scenario: name, bigMiB, limitMiB: round(limitBytes / MIB), busy: 0, writes: [] };
  const write = (label) => {
    const started = performance.now();
    try {
      writer.finalize();
    } catch (error) {
      if (!isBusyError(error)) throw error;
      result.busy += 1;
    }
    result.writes.push({
      label,
      ms: round(performance.now() - started),
      walMiB: round(walBytes(writer.databasePath) / MIB),
    });
  };
  try {
    result.journalSizeLimit = database.prepare("PRAGMA journal_size_limit").get().journal_size_limit;
    await peer.call("open", { path: writer.databasePath });
    if (peerHolds) await peer.call("hold");
    database.exec("CREATE TABLE wal_limit_probe (id INTEGER PRIMARY KEY, body BLOB NOT NULL)");
    const insert = database.prepare("INSERT INTO wal_limit_probe (body) VALUES (zeroblob(?))");
    const started = performance.now();
    database.exec("BEGIN IMMEDIATE");
    for (let index = 0; index < bigMiB; index += 1) insert.run(MIB);
    database.exec("COMMIT");
    result.largeTransactionMs = round(performance.now() - started, 0);
    result.walAfterLargeMiB = round(walBytes(writer.databasePath) / MIB);
    result.checkpointAfterLarge = checkpointFrames(database);
    write("first write");
    if (peerHolds) {
      await peer.call("release");
      write("first write after release");
      result.checkpointAfterRelease = checkpointFrames(database);
      write("second write after release");
    }
    const judged = result.writes.at(-1);
    result.walJudgedMiB = judged.walMiB;
    result.withinLimit = judged.walMiB * MIB <= limitBytes;
    await peer.call("close");
  } finally {
    peer.stop();
    writer.store.close();
    rmSync(writer.databasePath, { force: true });
    rmSync(`${writer.databasePath}-wal`, { force: true });
    rmSync(`${writer.databasePath}-shm`, { force: true });
  }
  return result;
}
