// Two-process scenarios for the WAL size limit (#672), shared by the bench (built store) and the fast test (source store).
import { fork } from "node:child_process";
import { mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { performance } from "node:perf_hooks";

export const MIB = 1024 * 1024;

/**
 * The part of a store this scenario uses.
 * @typedef {Pick<import("../../src/index.js").WorkIntelligenceStore, "addProject" | "updateProject" | "finalizeSession" | "databaseHandle" | "close">} WalStore
 */
/**
 * @typedef {object} LargeTransactionWrite
 * @property {string} label
 * @property {number} ms
 * @property {number} walMiB
 */
/**
 * @typedef {object} CheckpointFrames
 * @property {number} busy
 * @property {number} totalFrames
 * @property {number} backfilledFrames
 */
/**
 * @typedef {object} LargeTransactionResult
 * @property {string} scenario
 * @property {number} bigMiB
 * @property {number} limitMiB
 * @property {number} busy
 * @property {LargeTransactionWrite[]} writes
 * @property {number} journalSizeLimit
 * @property {number} largeTransactionMs
 * @property {number} walAfterLargeMiB
 * @property {CheckpointFrames} checkpointAfterLarge
 * @property {CheckpointFrames} [checkpointAfterRelease]
 * @property {number} walJudgedMiB
 * @property {boolean} withinLimit
 */

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

/** @param {string} databasePath @returns {number} */
export function walBytes(databasePath) {
  try {
    return statSync(`${databasePath}-wal`).size;
  } catch {
    return 0;
  }
}

/** @param {unknown} error @returns {boolean} */
export function isBusyError(error) {
  const code = Number(/** @type {{ errcode?: unknown } | undefined} */ (error)?.errcode) & 0xff;
  return code === SQLITE_BUSY || code === SQLITE_LOCKED;
}

/** @param {number} value @param {number} [digits] @returns {number} */
function round(value, digits = 2) {
  return Number(value.toFixed(digits));
}

/**
 * Forks the peer process; each call resolves once the peer has done it.
 * @returns {{ call(op: string, extra?: Record<string, unknown>): Promise<void>, stop(): void }}
 */
export function startPeer() {
  const child = fork(fileURLToPath(new URL("./wal-peer.mjs", import.meta.url)), [], {
    execArgv: ["--no-warnings"],
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  /** @type {Map<number, (message: { id: number, error?: string }) => void>} */
  const waiting = new Map();
  let sequence = 0;
  child.on("message", (raw) => {
    const message = /** @type {{ id: number, error?: string }} */ (raw);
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

/**
 * @param {import("node:sqlite").DatabaseSync} database
 * @returns {CheckpointFrames}
 */
function checkpointFrames(database) {
  const row = database.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
  return { busy: Number(row?.busy), totalFrames: Number(row?.log), backfilledFrames: Number(row?.checkpointed) };
}

/**
 * One synthetic project in a fresh store, and a write that finalizes one ordinary Session in it.
 * @param {new (databasePath: string) => WalStore} Store
 * @param {string} directory
 * @param {string} name
 */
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
 * @param {{ Store: new (databasePath: string) => WalStore, directory: string, bigMiB: number, limitBytes: number, peerHolds: boolean, writerLimit?: number }} options
 * @returns {Promise<LargeTransactionResult>}
 */
export async function largeTransactionScenario({ Store, directory, bigMiB, limitBytes, peerHolds, writerLimit }) {
  const name = `${peerHolds ? "reader" : "idle"}${writerLimit === undefined ? "" : `-limit-${writerLimit}`}`;
  const writer = openWriter(Store, directory, name);
  const database = writer.store.databaseHandle;
  // Only a control run overrides the setting, to show the scenario fails without it.
  if (writerLimit !== undefined) database.exec(`PRAGMA journal_size_limit = ${writerLimit}`);
  const peer = startPeer();
  /** @type {LargeTransactionWrite[]} */
  const writes = [];
  let busy = 0;
  const write = (label) => {
    const started = performance.now();
    try {
      writer.finalize();
    } catch (error) {
      if (!isBusyError(error)) throw error;
      busy += 1;
    }
    writes.push({
      label,
      ms: round(performance.now() - started),
      walMiB: round(walBytes(writer.databasePath) / MIB),
    });
  };
  try {
    const journalSizeLimit = Number(database.prepare("PRAGMA journal_size_limit").get()?.journal_size_limit);
    await peer.call("open", { path: writer.databasePath });
    if (peerHolds) await peer.call("hold");
    database.exec("CREATE TABLE wal_limit_probe (id INTEGER PRIMARY KEY, body BLOB NOT NULL)");
    const insert = database.prepare("INSERT INTO wal_limit_probe (body) VALUES (zeroblob(?))");
    const started = performance.now();
    database.exec("BEGIN IMMEDIATE");
    for (let index = 0; index < bigMiB; index += 1) insert.run(MIB);
    database.exec("COMMIT");
    const largeTransactionMs = round(performance.now() - started, 0);
    const walAfterLargeMiB = round(walBytes(writer.databasePath) / MIB);
    const checkpointAfterLarge = checkpointFrames(database);
    write("first write");
    /** @type {CheckpointFrames | undefined} */
    let checkpointAfterRelease;
    if (peerHolds) {
      await peer.call("release");
      write("first write after release");
      checkpointAfterRelease = checkpointFrames(database);
      write("second write after release");
    }
    const judged = writes[writes.length - 1];
    if (judged === undefined) throw new Error("The scenario made no write to judge.");
    await peer.call("close");
    return {
      scenario: name,
      bigMiB,
      limitMiB: round(limitBytes / MIB),
      busy,
      writes,
      journalSizeLimit,
      largeTransactionMs,
      walAfterLargeMiB,
      checkpointAfterLarge,
      ...(checkpointAfterRelease ? { checkpointAfterRelease } : {}),
      walJudgedMiB: judged.walMiB,
      withinLimit: judged.walMiB * MIB <= limitBytes,
    };
  } finally {
    peer.stop();
    writer.store.close();
    rmSync(writer.databasePath, { force: true });
    rmSync(`${writer.databasePath}-wal`, { force: true });
    rmSync(`${writer.databasePath}-shm`, { force: true });
  }
}
