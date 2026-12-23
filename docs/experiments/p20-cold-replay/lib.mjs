/*
 * Shared parts of the P2-0 cold-replay experiments: the WAL state, the gates being compared and the projection model.
 *
 * L = frames in the WAL since its last reset, C = frames of those already copied back (`wal_checkpoint(NOOP)`, which
 * takes no lock and does no work). The size of the `-wal` file is not L: a reset keeps the file, up to
 * journal_size_limit, so the file size is a high-water mark.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";

export const FRAME_BYTES = 4096 + 24;
const JOURNAL_SIZE_LIMIT = 16 * 1024 * 1024;

export function makeTempDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "cold-replay-"));
  process.on("exit", () => rmSync(directory, { recursive: true, force: true }));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));
  return directory;
}

/** `autocheckpoint` 1000 is SQLite's default, which every product connection has today. */
export function openConnection(file, { timeout = 5000, autocheckpoint = 1000, cacheKib = 16000 } = {}) {
  const db = new DatabaseSync(file, { timeout });
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA journal_size_limit = ${JOURNAL_SIZE_LIMIT};
    PRAGMA cache_size = -${cacheKib}; PRAGMA wal_autocheckpoint = ${autocheckpoint}`);
  return db;
}

export function checkpoint(db, mode) {
  const { busy, log, checkpointed } = db.prepare(`PRAGMA wal_checkpoint(${mode})`).get();
  return { busy, log, checkpointed };
}

/** TRUNCATE that never queues behind a reader or writer; the connection's own wait comes back afterwards. */
export function truncateNow(db, waitMs = 0) {
  const previous = db.prepare("PRAGMA busy_timeout").get().timeout;
  db.exec(`PRAGMA busy_timeout = ${waitMs}`);
  try {
    return checkpoint(db, "TRUNCATE");
  } finally {
    db.exec(`PRAGMA busy_timeout = ${previous}`);
  }
}

export function dataVersion(db) {
  return db.prepare("PRAGMA data_version").get().data_version;
}

export function isBusy(error) {
  return (error?.errcode & 0xff) === 5;
}

/**
 * The gates. `attempt(b, run)` runs one batch, expected to add b frames, or says why it did not. `hook(point)` is where
 * a schedule puts another connection's work.
 *
 * commits      (rule 1) start ⟺ checkpoint complete ∧ data_version unchanged from before it to inside the write lock
 * size         (rule 2) start ⟺ L + b ≤ W ∨ rule 1
 * truncate     (rule 3) start ⟺ TRUNCATE without waiting succeeded
 * giveUp       (rule 4) rule 1, or k refusals in a row
 * sizeTruncate (proposal) start ⟺ L + b ≤ W ∨ TRUNCATE without waiting succeeded
 * always       no gate
 * Broken variants: `busyOnly` takes busy = 0 of a PASSIVE checkpoint for "caught up"; `fileSize` reads L off the file.
 */
export function createGate(db, { rule, limit, giveUpAfter = 200, hook = () => {}, busyOnly = false, fileSize }) {
  const stats = { attempts: 0, lockTries: 0, locks: 0, batches: 0, busyRun: 0, maxBusyRun: 0, refused: 0 };
  Object.assign(stats, { frames: 0, maxFrames: 0, refusedRun: 0, maxRefusedRun: 0, holds: [], truncates: [], checkpoints: [], last: undefined });

  function fits(batchFrames) {
    return (fileSize ? fileSize() / FRAME_BYTES : checkpoint(db, "NOOP").log) + batchFrames <= limit;
  }

  function refuse(reason) {
    stats.refused += 1;
    stats.refusedRun += 1;
    stats.maxRefusedRun = Math.max(stats.maxRefusedRun, stats.refusedRun);
    return { ran: false, reason };
  }

  function passive() {
    const start = performance.now();
    stats.last = checkpoint(db, "PASSIVE");
    stats.checkpoints.push(performance.now() - start);
    return stats.last;
  }

  function locked(run, stillValid = () => true) {
    hook("before-lock");
    const before = checkpoint(db, "NOOP");
    stats.lockTries += 1;
    try {
      db.exec("BEGIN IMMEDIATE");
    } catch (error) {
      if (!isBusy(error)) throw error;
      stats.busyRun += 1;
      stats.maxBusyRun = Math.max(stats.maxBusyRun, stats.busyRun);
      return refuse("write lock busy");
    }
    const start = performance.now();
    stats.busyRun = 0;
    stats.locks += 1;
    if (!stillValid()) {
      db.exec("ROLLBACK");
      return refuse("another commit since the checkpoint");
    }
    const result = run();
    db.exec("COMMIT");
    stats.holds.push(performance.now() - start);
    stats.batches += 1;
    stats.refusedRun = 0;
    const after = checkpoint(db, "NOOP");
    // C only falls when the WAL was reset; then every frame in it is the batch's (and a foreground commit's, if any).
    stats.frames = after.checkpointed < before.checkpointed ? after.log : after.log - before.log;
    stats.maxFrames = Math.max(stats.maxFrames, stats.frames);
    hook("after-batch");
    return { ran: true, result };
  }

  function afterQuietCheckpoint(run) {
    const before = dataVersion(db);
    hook("before-checkpoint");
    const { busy, log, checkpointed } = passive();
    hook("after-checkpoint");
    if (busy || log !== checkpointed) return refuse("checkpoint incomplete");
    return locked(run, () => dataVersion(db) === before);
  }

  function afterTruncate(run) {
    hook("before-checkpoint");
    const copied = passive();
    hook("after-checkpoint");
    if (busyOnly) return copied.busy ? refuse("checkpoint busy") : locked(run);
    const start = performance.now();
    stats.last = truncateNow(db);
    stats.truncates.push(performance.now() - start);
    return stats.last.busy ? refuse("WAL not reset") : locked(run);
  }

  function attempt(batchFrames, run) {
    stats.attempts += 1;
    switch (rule) {
      case "commits":
        return afterQuietCheckpoint(run);
      case "size":
        return fits(batchFrames) ? locked(run) : afterQuietCheckpoint(run);
      case "truncate":
        return afterTruncate(run);
      case "giveUp":
        return stats.refusedRun >= giveUpAfter ? locked(run) : afterQuietCheckpoint(run);
      case "sizeTruncate":
        return fits(batchFrames) ? locked(run) : afterTruncate(run);
      case "always":
        return locked(run);
      default:
        throw new Error(`Unknown rule ${rule}`);
    }
  }

  return { attempt, stats };
}

const PART_WIDTH = 3;
const partKey = (part) => `part-${String(part).padStart(PART_WIDTH, "0")}`;

/** Synthetic facts in `parts` key ranges and an empty projection of them with both query orders as indexes. */
export function createModel(file, { parts, sessions, paths }) {
  const db = openConnection(file);
  db.exec(`
    CREATE TABLE fact(session_id TEXT, path TEXT, project_id TEXT, completed_at TEXT, kind TEXT,
      PRIMARY KEY(session_id, path)) WITHOUT ROWID;
    CREATE TABLE p(session_id TEXT, path TEXT, project_id TEXT, completed_at TEXT, kind TEXT,
      PRIMARY KEY(session_id, path)) WITHOUT ROWID;
    CREATE INDEX p_by_path ON p(project_id, path, completed_at, session_id);
    CREATE INDEX p_by_time ON p(project_id, completed_at, session_id, path);
    CREATE TABLE part(id INTEGER PRIMARY KEY, dirty INTEGER NOT NULL, sid TEXT NOT NULL, path TEXT NOT NULL);
    CREATE TABLE fg(id INTEGER PRIMARY KEY, v INTEGER);
    INSERT INTO fg VALUES(1, 0);
    BEGIN`);
  const insert = db.prepare("INSERT INTO fact VALUES(?,?,?,?,'modified')");
  for (let part = 0; part < parts; part += 1) {
    db.prepare("INSERT INTO part VALUES(?,1,'','')").run(part);
    for (let session = 0; session < sessions; session += 1) {
      const at = new Date(1.7e12 + (part * sessions + session) * 6e5).toISOString();
      for (let file = 0; file < paths; file += 1) {
        const path = `packages/module-${(file * 7919) % 97}/src/some-directory-name/file-${String(file).padStart(5, "0")}.ts`;
        insert.run(`${partKey(part)}-session-${String(session).padStart(5, "0")}`, path, `project-${part % 4}`, at);
      }
    }
  }
  db.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
}

/**
 * One batch: the next dirty part after the one served last (round robin), its next n facts after the cursor, and the
 * projection of that key range replaced by them. Facts are read under the write lock, and a change of a part's facts
 * puts its cursor back to the start, so a part turns clean only when every range was read after its last change.
 * After the last change at most Σ over dirty parts of ⌊rows / n⌋ + 1 batches remain.
 */
export function createRebuild(db, { rowsPerBatch, lowestFirst = false, staleRead = false }) {
  const next = db.prepare("SELECT * FROM part WHERE dirty = 1 ORDER BY id <= ?, id LIMIT 1");
  const read = db.prepare(`SELECT * FROM fact WHERE (session_id, path) > (?, ?) AND session_id < ?
    ORDER BY session_id, path LIMIT ?`);
  const remove = db.prepare(
    "DELETE FROM p WHERE (session_id, path) > (?, ?) AND (session_id, path) <= (?, ?) AND session_id < ?",
  );
  const insert = db.prepare("INSERT INTO p VALUES(?,?,?,?,?)");
  const advance = db.prepare("UPDATE part SET sid = ?, path = ?, dirty = ? WHERE id = ?");
  let served = -1;
  let prepared;

  function load() {
    const part = next.get(lowestFirst ? -1 : served);
    if (!part) return undefined;
    const from = part.sid || partKey(part.id);
    const until = partKey(part.id + 1);
    return { part, from, until, rows: read.all(from, part.path, until, rowsPerBatch) };
  }

  return {
    pending: () => db.prepare("SELECT COUNT(*) AS n FROM part WHERE dirty = 1").get().n,
    /** Only the broken `staleRead` variant uses what was read here, before the lock. */
    prepare() {
      prepared = staleRead ? load() : undefined;
    },
    run() {
      const work = prepared ?? load();
      if (!work) return undefined;
      const { part, from, until, rows } = work;
      const last = rows.length < rowsPerBatch ? { session_id: until, path: "" } : rows.at(-1);
      remove.run(from, part.path, last.session_id, last.path, until);
      for (const row of rows) insert.run(row.session_id, row.path, row.project_id, row.completed_at, row.kind);
      const done = rows.length < rowsPerBatch;
      advance.run(last.session_id, last.path, done ? 0 : 1, part.id);
      served = part.id;
      return { part: part.id, rows: rows.length };
    },
  };
}

/** A foreground change of facts: one file dropped, one renamed, one kind changed; the part starts over. */
export function changeFacts(db, part, step, { keepCursor = false } = {}) {
  const sessions = [partKey(part), partKey(part + 1)];
  const pick = db.prepare("SELECT * FROM fact WHERE session_id > ? AND session_id < ? LIMIT 1 OFFSET ?");
  db.exec("BEGIN IMMEDIATE");
  const [gone, changed] = [pick.get(...sessions, step % 40), pick.get(...sessions, (step * 13 + 5) % 60)];
  db.prepare("DELETE FROM fact WHERE session_id = ? AND path = ?").run(gone.session_id, gone.path);
  db.prepare("INSERT INTO fact VALUES(?,?,?,?,'added')").run(
    gone.session_id,
    `renamed/${String(step).padStart(6, "0")}.ts`,
    gone.project_id,
    gone.completed_at,
  );
  db.prepare("UPDATE fact SET kind = ? WHERE session_id = ? AND path = ?").run(
    `edit-${step}`,
    changed.session_id,
    changed.path,
  );
  db.prepare(`UPDATE part SET dirty = 1 ${keepCursor ? "" : ", sid = '', path = ''"} WHERE id = ?`).run(part);
  db.exec("COMMIT");
}

/** Rows that differ between the projection and the facts, plus what `integrity_check` says about both indexes. */
export function differences(db) {
  const { n } = db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM (SELECT * FROM fact EXCEPT SELECT * FROM p))
            + (SELECT COUNT(*) FROM (SELECT * FROM p EXCEPT SELECT * FROM fact)) AS n`,
    )
    .get();
  const integrity = db.prepare("PRAGMA integrity_check").get().integrity_check;
  return integrity === "ok" ? n : `${n}; ${integrity}`;
}
