// What the retention scripts share: synthetic databases (the bench generator, kept in a cache folder), one marked
// Session written through the built store, and the byte search. Run `pnpm build` first. Only temporary files are written.
import { Buffer } from "node:buffer";
import {
  closeSync,
  copyFileSync,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
} from "node:fs";
import { readSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, URL } from "node:url";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { generateScaleDatabase, TIERS } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";

export { DatabaseSync, WorkIntelligenceStore };
export const REPOSITORY = fileURLToPath(new URL("../../../", import.meta.url));
export const FLAGS = Object.fromEntries(
  process.argv.slice(2).map((flag) => /^--([^=]+)(?:=(.*))?$/.exec(flag)?.slice(1) ?? [flag, true]),
);
export const scratch = mkdtempSync(join(tmpdir(), "p40-retention-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const CACHE = process.env.P40_CACHE ?? join(tmpdir(), "p40-retention-cache");

/** The generated database of a tier, made once (S about 5 s, M 20 s, L 100 s) and then copied by each script. */
export async function baseDatabase(tier) {
  const file = join(CACHE, `base-${tier}.sqlite`);
  if (!existsSync(file)) {
    const directory = join(CACHE, `making-${tier}-${process.pid}`);
    mkdirSync(directory, { recursive: true });
    const { store, databasePath } = await generateScaleDatabase({ tier, directory, repositoryRoot: REPOSITORY });
    store.databaseHandle.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    store.close();
    renameSync(databasePath, file);
    rmSync(directory, { recursive: true, force: true });
  }
  return { file, sessions: TIERS[tier].sessions };
}

let worlds = 0;
/** A private copy of `file`, opened by the product. */
export function openCopy(file) {
  const directory = join(scratch, `world-${(worlds += 1)}`);
  mkdirSync(directory);
  const path = join(directory, "main.sqlite");
  if (file) copyFileSync(file, path);
  return { directory, path, store: new WorkIntelligenceStore(path) };
}

// ---- the marked Session ----

/*
 * A marker is one search token: a head of its own, a 12-letter unit four times, a tail that names the field.
 * - FTS5 stores a term without the prefix it shares with the term before it, so searching for the whole marker misses it.
 *   Heads differ in their first letters, so only head letters are ever dropped.
 * - A value can be cut in two by a page end. The repeated part is 48 letters: a cut leaves 24 or more on one side, and any
 *   23 letters in a row of it hold a whole unit. So one search for the unit finds every copy, cut once or not at all.
 */
export const UNIT = "qzjxvkwqpzyx";
export const FIELDS = ["title", "summary", "outcome", "decision", "nextstep", "path", "event", "verify", "raw"];
const HEADS = "bcdfghklmnprst";
export const markerOf = (field, unit = UNIT) => {
  const head = HEADS[[...FIELDS, "voidreason", "evidence", "knowledge", "diagram"].indexOf(field)];
  return `${head}${head}xq${unit.repeat(4)}zz${field}zz`;
};

/** One Session with a marker in every kind of text it can hold, one long text (overflow pages) and one Knowledge from it. */
export function addMarkedSession({ store, directory }, { unit = UNIT, key = "marked", rawBytes = 60_000 } = {}) {
  const mark = (field) => markerOf(field, unit);
  const root = join(directory, `workspace-${key}`);
  mkdirSync(root, { recursive: true });
  const project = store.addProject(`Marked ${key}`, root);
  store.updateProject(project.id, { status: "tracked" });
  const done = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title: `Title ${mark("title")}`,
    summary: `Summary ${mark("summary")}.`,
    workSummary: {
      outcomes: [`Outcome ${mark("outcome")}`],
      scope: [],
      decisions: [{ text: `Decision ${mark("decision")}`, origin: "agent_autonomous" }],
      verification: [],
      nextSteps: [`Next ${mark("nextstep")}`],
    },
    changedFiles: [`src/${mark("path")}.ts`],
    verification: { status: "passed", summary: `Verified ${mark("verify")}` },
    events: [{ type: "execution", summary: `Event ${mark("event")}`, occurredAt: "2026-12-01T00:00:00.000Z" }],
  });
  if (done.outcome !== "finalized") throw new Error(`Not finalized: ${JSON.stringify(done)}`);
  const id = done.session.id;
  const db = store.databaseHandle;
  const at = "2026-12-01T00:00:00.000Z";
  // The two texts the plain finalize call does not write; as an import or an older release leaves them.
  const filler = "synthetic handoff filler text. ".repeat(Math.ceil(rawBytes / 31));
  db.prepare("INSERT INTO raw_snapshots VALUES (?, ?, ?, 'handoff', NULL, ?, ?)").run(
    `raw-${key}`,
    id,
    project.id,
    `${filler}${mark("raw")} ${filler}`,
    at,
  );
  db.prepare(
    "INSERT INTO evidence (id, session_id, project_id, kind, reference, captured_at) VALUES (?,?,?,?,?,?)",
  ).run(`evidence-${key}`, id, project.id, "test", `ref ${mark("evidence")}`, at);
  store.syncSearchIndex();
  return { id, projectId: project.id, root };
}

export function voidSession(store, sessionId, unit = UNIT) {
  const done = store.setSessionVoid({ sessionId, voided: true, reason: `Void ${markerOf("voidreason", unit)}` });
  if (done.outcome !== "session_void_updated") throw new Error(`Not voided: ${JSON.stringify(done)}`);
}

// ---- the byte search ----

const CHUNK = 64 * 1024 * 1024;
/** Every offset of `unit`'s bytes in a file, non-overlapping; knows nothing of SQLite. */
export function byteOffsets(file, unit = UNIT) {
  if (!existsSync(file)) return [];
  const wanted = Buffer.from(unit);
  const fd = openSync(file, "r");
  const found = [];
  try {
    const { size } = fstatSync(fd);
    const buffer = Buffer.allocUnsafe(Math.min(CHUNK, size) + wanted.length);
    for (let start = 0; start < size; start += CHUNK) {
      const length = readSync(fd, buffer, 0, Math.min(CHUNK + wanted.length - 1, size - start), start);
      const part = buffer.subarray(0, length);
      for (let at = part.indexOf(wanted); at >= 0 && at < CHUNK; at = part.indexOf(wanted, at + wanted.length)) {
        if (found.length === 0 || start + at >= found.at(-1) + wanted.length) found.push(start + at);
      }
    }
  } finally {
    closeSync(fd);
  }
  return found;
}

const PAGE = 4096;
/** The free pages of a database file, read from the file format (header offset 32, then the trunk chain). */
export function freePages(file) {
  const fd = openSync(file, "r");
  const page = (number) => {
    const bytes = Buffer.alloc(PAGE);
    readSync(fd, bytes, 0, PAGE, (number - 1) * PAGE);
    return bytes;
  };
  try {
    const free = new Set();
    for (let trunk = page(1).readUInt32BE(32); trunk !== 0;) {
      free.add(trunk);
      const bytes = page(trunk);
      const leaves = bytes.readUInt32BE(4);
      for (let index = 0; index < leaves; index += 1) free.add(bytes.readUInt32BE(8 + 4 * index));
      trunk = bytes.readUInt32BE(0);
    }
    return free;
  } finally {
    closeSync(fd);
  }
}

/**
 * Where the main file holds the unit: free pages, pages of the full-text index, pages of other tables. The page's table
 * comes from `dbstat`, so the caller checkpoints first or reads a copy without its WAL.
 */
export function placesInMain(file, unit = UNIT) {
  const pages = [...new Set(byteOffsets(file, unit).map((offset) => Math.floor(offset / PAGE) + 1))];
  const places = { free: 0, fts: 0, table: 0, tables: new Set() };
  if (pages.length === 0) return places;
  const free = freePages(file);
  const used = pages.filter((page) => !free.has(page));
  places.free = pages.length - used.length;
  if (used.length > 0) {
    // immutable: the main file alone, whatever its WAL says, as the bytes were searched.
    const db = new DatabaseSync(`file:${file}?mode=ro&immutable=1`, { readOnly: true });
    try {
      const names = db.prepare(`SELECT name FROM dbstat WHERE pageno IN (SELECT value FROM json_each(?))`);
      for (const { name } of names.all(JSON.stringify(used))) {
        places[name.startsWith("search_fts") ? "fts" : "table"] += 1;
        places.tables.add(name);
      }
    } finally {
      db.close();
    }
  }
  return places;
}

// ---- work ----

/** Bytes this process passed to write calls, the kernel's count (Linux); undefined elsewhere. */
export function bytesWritten() {
  return existsSync("/proc/self/io")
    ? Number(/wchar: (\d+)/.exec(readFileSync("/proc/self/io", "utf8"))[1])
    : undefined;
}
export function bytesRead() {
  return existsSync("/proc/self/io")
    ? Number(/rchar: (\d+)/.exec(readFileSync("/proc/self/io", "utf8"))[1])
    : undefined;
}

export function measure(run) {
  const read = bytesRead();
  const written = bytesWritten();
  const started = performance.now();
  const value = run();
  const ms = performance.now() - started;
  return { value, ms, written: bytesWritten() - written, read: bytesRead() - read };
}

export const mib = (bytes) => (bytes / 1048576).toFixed(bytes < 10 * 1048576 ? 2 : 0);

/** One line per check; the process fails if any is not as expected. */
let failed = 0;
export function check(name, passed, detail = "") {
  if (!passed) failed += 1;
  process.stdout.write(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}\n`);
}
process.on("exit", (code) => {
  if (failed > 0 && code === 0) process.exitCode = 1;
});
export const print = (text = "") => process.stdout.write(`${text}\n`);
