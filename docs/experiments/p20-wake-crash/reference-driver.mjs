import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { STEPS } from "./contract.mjs";

// The smallest model of the agreed design, only here to show that the scenarios can pass and can fail. Not a framework.
//   F = fact(id, owner, value)          P(owner) = sum(value * version + 1) over the owner's facts
//   queue(revision, owner)              one revision per fact transaction, one row per affected owner
//   uncovered = rows with (revision, owner) > (checkpoint + 1, batch_cursor)
const BATCH = 4;
const SQLITE_BUSY = 5;

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  CREATE TABLE fact(id INTEGER PRIMARY KEY, owner TEXT NOT NULL CHECK(owner <> ''), value INTEGER NOT NULL);
  CREATE INDEX fact_owner ON fact(owner);
  CREATE TABLE queue(revision INTEGER, owner TEXT, PRIMARY KEY(revision, owner)) WITHOUT ROWID;
  CREATE TABLE projection(owner TEXT PRIMARY KEY, total INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE meta(head INTEGER, checkpoint INTEGER, batch_cursor TEXT, stored_version INTEGER, state TEXT,
    build_cursor TEXT);
  INSERT INTO meta VALUES(0, 0, NULL, 0, 'ready', NULL);`;

/** Every wrong version, as the one line it changes below (search for the key) and what that line gets wrong. */
export const FAULTS = {
  "baseline-after-check": "takes the data_version baseline after the queue check",
  "busy-not-pending": "BUSY leaves waking up to data_version",
  "failure-not-pending": "a failed slice leaves waking up to data_version",
  "commit-clears-pending": "expects its own commit to change its own data_version",
  "own-write-not-pending": "expects a fact written on its own connection to change data_version",
  "stale-worklist": "uses the rows it read before it had the lock",
  "baseline-after-commit": "refreshes the baseline after its own commit",
  "next-group-ignored": "keeps going only while a batch is unfinished",
  "always-pending": "never goes idle",
  "split-commit": "commits the projected rows before the progress",
  "progress-first": "commits the progress before the projected rows",
  "lazy-progress": "writes the progress of a slice after its COMMIT",
  "asleep-on-open": "looks at the version when it opens, but not at the queue",
  "checkpoint-past-group": "moves the checkpoint to the group it is still working on",
  "cursor-in-memory": "keeps the batch cursor in memory only",
  "cursor-survives-upgrade": "keeps the old version's build cursor",
  "rebuild-facts-only": "enumerates owners(F) and not owners(P)",
  "build-cursor-in-memory": "trusts the build cursor it remembers over the stored one",
  "defer-to-other": "leaves an unfinished batch to the process that started it",
  "wal-removed-on-open": "deletes a WAL that has no -shm next to it as if it were stale",
};

export function createDriver({ fault } = {}) {
  if (fault !== undefined && !(fault in FAULTS)) throw new Error(`Unknown fault: ${fault}`);
  return {
    name: fault ? `reference with ${fault}` : "reference",
    steps: new Set(Object.values(STEPS)),
    batch: BATCH,
    extraBuildSlices: 0,
    rebuild,
    create(dbPath) {
      const db = new DatabaseSync(dbPath);
      db.exec(SCHEMA);
      db.close();
    },
    open: (options) => new Session(options, (name) => name === fault),
  };
}

/** The independent answer: plain JavaScript over raw facts, sharing no SQL and no code with the session. */
function rebuild(facts, version) {
  const totals = new Map();
  for (const { owner, value } of facts) totals.set(owner, (totals.get(owner) ?? 0) + value * version + 1);
  return totals;
}

class Session {
  constructor({ dbPath, codeVersion, onStep = () => {}, cachePages }, has) {
    if (has("wal-removed-on-open") && !fs.existsSync(`${dbPath}-shm`)) fs.rmSync(`${dbPath}-wal`, { force: true });
    this.db = new DatabaseSync(dbPath, { timeout: 0 });
    if (cachePages) this.db.exec(`PRAGMA cache_size = ${cachePages}; PRAGMA cache_spill = ${cachePages}`);
    this.codeVersion = codeVersion;
    this.step = onStep;
    this.has = has;
    this.remembered = {};
    // A new process knows nothing, so it has to look once: data_version compares two reads of one connection only.
    this.pending = !has("asleep-on-open") || this.meta().stored_version !== codeVersion;
    this.dvSeen = this.dataVersion();
  }

  tick() {
    const dv = this.dataVersion();
    if (!this.pending && dv === this.dvSeen) return { outcome: "idle" };
    this.pending = true; // cleared only by proof that nothing is left, so every early exit keeps the work scheduled
    this.step(STEPS.BASELINE);
    const work = this.hasWork();
    const peeked = this.uncovered();
    this.step(STEPS.CHECKED);
    this.dvSeen = this.has("baseline-after-check") ? this.dataVersion() : dv;
    if (!work) {
      this.pending = this.has("always-pending");
      return { outcome: "empty" };
    }
    this.step(STEPS.BEFORE_LOCK);
    try {
      this.db.exec("BEGIN IMMEDIATE");
    } catch (error) {
      if ((error.errcode & 0xff) !== SQLITE_BUSY) throw error;
      if (this.has("busy-not-pending")) this.pending = false;
      return { outcome: "busy" };
    }
    let more;
    try {
      this.slice(peeked);
      more = this.hasWork();
      this.step(STEPS.BEFORE_COMMIT);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      if (this.has("failure-not-pending")) this.pending = false;
      return { outcome: "failed", error };
    }
    this.step(STEPS.COMMITTED);
    if (this.has("lazy-progress")) this.saveProgress(this.remembered.progress);
    if (this.has("baseline-after-commit")) this.dvSeen = this.dataVersion();
    if (this.has("next-group-ignored")) more = this.meta().batch_cursor !== null;
    this.pending = (more && !this.has("commit-clears-pending")) || this.has("always-pending");
    return { outcome: "committed" };
  }

  /** One transaction's work: up to BATCH owners of the rebuild if there is one, else up to BATCH queue rows. */
  slice(peeked) {
    const meta = this.meta();
    if (meta.stored_version !== this.codeVersion) {
      meta.stored_version = this.codeVersion;
      meta.state = "building";
      if (!this.has("cursor-survives-upgrade")) meta.build_cursor = null;
    }
    let owners;
    if (meta.state === "building") {
      const from = (this.has("build-cursor-in-memory") && this.remembered.build) || meta.build_cursor;
      const found = this.ownersAfter(from ?? "");
      owners = found.slice(0, BATCH);
      meta.build_cursor = found.length > BATCH ? owners.at(-1) : null;
      if (meta.build_cursor === null) meta.state = "ready";
      this.remembered.build = meta.build_cursor;
    } else {
      const rows = this.has("stale-worklist") ? peeked : this.uncovered();
      const next = rows[BATCH];
      const last = rows.slice(0, BATCH).at(-1);
      owners = rows.slice(0, BATCH).map((row) => row.owner);
      // C' = max{ r | every group up to r is fully covered } = (lowest uncovered revision) - 1, or head if none is left.
      meta.checkpoint = next ? next.revision - 1 : meta.head;
      meta.batch_cursor = next?.revision === last.revision ? last.owner : null;
      if (this.has("checkpoint-past-group")) meta.checkpoint = last.revision;
      this.remembered.batch = meta.batch_cursor;
      if (this.has("cursor-in-memory")) meta.batch_cursor = null;
    }
    if (this.has("progress-first")) this.commitEarly(() => this.saveProgress(meta));
    for (const owner of owners) {
      this.project(owner);
      this.step(STEPS.ROW);
    }
    if (this.has("split-commit")) this.commitEarly(() => {});
    if (this.has("lazy-progress")) this.remembered.progress = meta;
    else this.saveProgress(meta);
  }

  commitEarly(write) {
    write();
    this.db.exec("COMMIT; BEGIN IMMEDIATE");
  }

  saveProgress(meta) {
    this.db
      .prepare("UPDATE meta SET checkpoint = ?, batch_cursor = ?, stored_version = ?, state = ?, build_cursor = ?")
      .run(meta.checkpoint, meta.batch_cursor, meta.stored_version, meta.state, meta.build_cursor);
    this.db.prepare("DELETE FROM queue WHERE revision <= ?").run(meta.checkpoint);
  }

  project(owner) {
    this.db.prepare("DELETE FROM projection WHERE owner = ?").run(owner);
    this.db
      .prepare(
        `INSERT INTO projection SELECT owner, sum(value * ? + 1) FROM fact INDEXED BY fact_owner WHERE owner = ?
         GROUP BY owner`,
      )
      .run(this.codeVersion, owner);
  }

  hasWork() {
    const meta = this.meta();
    if (this.has("defer-to-other") && meta.batch_cursor !== null && !this.remembered.batch) return false;
    return meta.stored_version !== this.codeVersion || meta.state !== "ready" || this.uncovered().length > 0;
  }

  /** The first BATCH + 1 uncovered queue rows; the extra one says where the next slice starts. */
  uncovered() {
    const { checkpoint, batch_cursor: stored } = this.meta();
    const cursor = this.has("cursor-in-memory") ? this.remembered.batch : stored;
    return this.db
      .prepare("SELECT revision, owner FROM queue WHERE (revision, owner) > (?, ?) ORDER BY revision, owner LIMIT ?")
      .all(checkpoint + 1, cursor ?? "", BATCH + 1);
  }

  /** owners(F) ∪ owners(P) after a key: two ordered streams, each cut to what the merge can use. */
  ownersAfter(cursor) {
    const stream = (table) =>
      `SELECT * FROM (SELECT DISTINCT owner FROM ${table} WHERE owner > :cursor ORDER BY owner LIMIT :limit)`;
    const tables = this.has("rebuild-facts-only") ? ["fact"] : ["fact", "projection"];
    return this.db
      .prepare(`${tables.map(stream).join(" UNION ")} ORDER BY owner LIMIT :limit`)
      .all({ cursor, limit: BATCH + 1 })
      .map((row) => row.owner);
  }

  writeFacts(changes) {
    const ownerOf = this.db.prepare("SELECT owner FROM fact WHERE id = ?");
    this.db.exec("BEGIN IMMEDIATE");
    const { head } = this.db.prepare("UPDATE meta SET head = head + 1 RETURNING head").get();
    for (const { id, owner, value } of changes) {
      const affected = [ownerOf.get(id)?.owner, owner].filter((name) => name !== undefined);
      this.db.prepare("DELETE FROM fact WHERE id = ?").run(id);
      if (owner !== undefined) this.db.prepare("INSERT INTO fact VALUES(?, ?, ?)").run(id, owner, value);
      for (const name of affected) this.db.prepare("INSERT OR IGNORE INTO queue VALUES(?, ?)").run(head, name);
    }
    this.db.exec("COMMIT");
    if (!this.has("own-write-not-pending")) this.pending = true;
    return head;
  }

  readState() {
    const row = this.db
      .prepare(
        `SELECT *, NOT EXISTS(SELECT 1 FROM queue WHERE revision > checkpoint) AND batch_cursor IS NULL
           AND stored_version = ? AND state = 'ready' AS current FROM meta`,
      )
      .get(this.codeVersion);
    return {
      checkpoint: row.checkpoint,
      batchCursor: row.batch_cursor,
      buildCursor: row.build_cursor,
      storedVersion: row.stored_version,
      state: row.state,
      current: row.current === 1,
    };
  }

  facts() {
    return this.db.prepare("SELECT id, owner, value FROM fact ORDER BY id").all();
  }

  projection() {
    const rows = this.db.prepare("SELECT owner, total FROM projection ORDER BY owner").all();
    return new Map(rows.map((row) => [row.owner, row.total]));
  }

  plantOrphan(owner) {
    this.db.prepare("INSERT INTO projection VALUES(?, -1)").run(owner);
  }

  close() {
    this.db.close();
  }

  dataVersion() {
    return this.db.prepare("PRAGMA data_version").get().data_version;
  }

  meta() {
    return { ...this.db.prepare("SELECT * FROM meta").get() };
  }
}
