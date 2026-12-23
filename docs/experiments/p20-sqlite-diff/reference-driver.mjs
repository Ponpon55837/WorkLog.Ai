import { DatabaseSync } from "node:sqlite";
import { compareSqlText } from "../../../packages/storage/dist/sql-text-order.js"; // not a package export: needs `pnpm build`
import { ABILITIES, LIMITS, WORK } from "./contract.mjs";

// The smallest model of the agreed design, here only to show that the scenarios can pass and can fail. Not a framework.
//   one owner     O by index order, D sorted by compareSqlText, two-pointer merge, read and written in one transaction
//   enumeration   owners(F) ∪ owners(P) as an ordered merge; build_cursor is the last owner processed
//   walk          one row per changed group, reset to the start whenever a queue row of that group is covered
const SQLITE_BUSY = 5;

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  CREATE TABLE grp(id TEXT PRIMARY KEY, label TEXT) WITHOUT ROWID;
  CREATE TABLE source(id TEXT PRIMARY KEY, group_id TEXT NOT NULL, voided INTEGER NOT NULL, items_json TEXT NOT NULL);
  CREATE INDEX source_group ON source(group_id, id);
  CREATE TABLE queue(revision INTEGER, kind TEXT, key TEXT, PRIMARY KEY(revision, kind, key)) WITHOUT ROWID;
  CREATE TABLE walk(group_id TEXT PRIMARY KEY, position TEXT NOT NULL) WITHOUT ROWID;
  CREATE TABLE path_row(session_id TEXT, path_exact TEXT, value INTEGER NOT NULL, label TEXT NOT NULL,
    PRIMARY KEY(session_id, path_exact)) WITHOUT ROWID;
  CREATE TABLE oversize(session_id TEXT PRIMARY KEY, group_id TEXT NOT NULL) WITHOUT ROWID;
  CREATE TABLE meta(revision INTEGER, last_revision INTEGER, state TEXT, build_from INTEGER, build_cursor TEXT);
  INSERT INTO meta VALUES(0, 0, 'ready', NULL, NULL);`;

/** Every wrong version, as the one place it changes below (search for the key) and what that place gets wrong. */
export const FAULTS = {
  "cursor-at-lookahead": "moves the cursor to the greatest key it read, not the last it processed",
  "stale-lookahead": "uses what it read ahead in the previous transaction",
  "facts-at-start": "uses the facts as they were when the enumeration or walk began",
  "walked-is-done": "does not queue an owner the build cursor or its group's walk has already passed",
  "ready-without-catch-up": "sets ready when the enumeration ends and treats the queue as covered",
  "ready-before-catch-up": "sets ready when the enumeration ends, with the queue still waiting",
  "facts-only": "enumerates owners(F) and not owners(P)",
  "rows-only": "takes owners(P) from the path rows and forgets the incompleteness marks",
  "keys-only": "compares keys and not contents",
  "rewrite-all": "deletes and inserts every row of the owner",
  "delete-by-path": "deletes a path without saying whose",
  "walk-not-reset": "lets a walk go on from where it is when its group changes again",
  "current-ignores-walk": "reports current while a walk is unfinished",
  "oversize-unmarked": "leaves a source over the limit out without marking its group",
  "limit-on-raw-items": "compares K with the listed items and not with the distinct paths",
  "invalid-is-free": "does not charge the voided sources it reads to the slice",
  "group-scan": "finds a group's sources by scanning the primary key",
};

export function createDriver({ fault } = {}) {
  if (fault !== undefined && !(fault in FAULTS)) throw new Error(`Unknown fault: ${fault}`);
  return {
    name: fault ? `reference with ${fault}` : "reference",
    abilities: new Set(Object.values(ABILITIES)),
    create(dbPath) {
      const db = new DatabaseSync(dbPath);
      db.exec(SCHEMA);
      db.close();
    },
    open: (options) => new Session({ ...LIMITS, ...options }, (name) => name === fault),
  };
}

const spelled = (path) =>
  path
    .replaceAll("\\", "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/$/, "");

class Session {
  constructor({ dbPath, onStatement, ...limits }, has) {
    this.db = new DatabaseSync(dbPath, { timeout: 0 });
    this.limits = limits;
    this.has = has;
    this.onStatement = onStatement;
    this.prepared = new Map();
    this.remembered = new Map();
    this.resetWork();
  }

  step() {
    this.resetWork();
    try {
      this.db.exec("BEGIN IMMEDIATE");
    } catch (error) {
      if ((error.errcode & 0xff) !== SQLITE_BUSY) throw error;
      return { outcome: "busy", work: this.work };
    }
    try {
      const outcome = this.hasWork() ? "committed" : "empty";
      if (outcome === "committed") this.slice();
      this.db.exec("COMMIT");
      return { outcome, work: this.work };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Projected rows, cursors, queue coverage and state of one slice, all in the caller's transaction. */
  slice() {
    const meta = this.meta();
    this.used = 0;
    if (meta.build_from === null) {
      this.coverQueue();
      this.advanceWalks();
      this.settleRevision();
    } else this.enumerate(meta);
    if (!this.has("ready-before-catch-up") || this.meta().build_from !== null)
      if (this.hasWork({ beyondState: true })) return;
    this.run("UPDATE meta SET state = 'ready'");
  }

  room() {
    return this.used < this.limits.units && this.work.jsonBytes < this.limits.maxBytes;
  }

  enumerate(meta) {
    const found = this.ownersAfter(meta.build_cursor);
    this.rememberAllAtStart(meta.build_cursor, () => this.ownersAfter(null, Infinity));
    const last = this.processSome(found);
    const finished = found.length === 0 || last === found.at(-1);
    const cursor = this.has("cursor-at-lookahead") ? found.at(-1) : last;
    if (!finished) {
      this.run("UPDATE meta SET build_cursor = ?", cursor);
      return;
    }
    if (this.has("ready-without-catch-up")) this.run("DELETE FROM queue");
    this.run("UPDATE meta SET last_revision = build_from, build_from = NULL, build_cursor = NULL");
    this.settleRevision();
  }

  coverQueue() {
    for (const { revision, kind, key } of this.all(
      "SELECT revision, kind, key FROM queue ORDER BY revision, kind, key LIMIT ?",
      this.limits.units,
    )) {
      if (!this.room()) break;
      this.work.keysRead += 1;
      this.used += 1;
      if (kind === "source") this.project(key, this.derive(key));
      else
        this.run(
          `INSERT INTO walk VALUES(?, '') ON CONFLICT DO ${this.has("walk-not-reset") ? "NOTHING" : "UPDATE SET position = ''"}`,
          key,
        );
      this.run("DELETE FROM queue WHERE revision = ? AND kind = ? AND key = ?", revision, kind, key);
    }
  }

  advanceWalks() {
    while (this.room()) {
      const walk = this.get("SELECT group_id, position FROM walk ORDER BY group_id LIMIT 1");
      if (!walk) return;
      const owners = (after, limit) =>
        this.all(
          `SELECT id, voided FROM source ${this.has("group-scan") ? "NOT INDEXED" : "INDEXED BY source_group"}
           WHERE group_id = ? AND id > ? ORDER BY id LIMIT ?`,
          walk.group_id,
          after,
          limit,
        );
      const limit = this.has("invalid-is-free") ? -1 : this.limits.units - this.used + this.limits.readAhead;
      const found = owners(walk.position, limit);
      this.work.keysRead += found.length;
      this.rememberAllAtStart(walk.position, () => owners("", -1).map((row) => row.id));
      if (this.has("invalid-is-free")) for (const row of found) if (row.voided) this.project(row.id, this.derive(row.id));
      const keys = found.filter((row) => !this.has("invalid-is-free") || !row.voided).map((row) => row.id);
      const last = this.processSome(keys);
      if (keys.length === 0 || last === keys.at(-1)) {
        this.run("DELETE FROM walk WHERE group_id = ?", walk.group_id);
        if (keys.length === 0) this.used += 1; // looking at a walk is work too, or empty groups would be free
      } else
        this.run(
          "UPDATE walk SET position = ? WHERE group_id = ?",
          this.has("cursor-at-lookahead") ? keys.at(-1) : last,
          walk.group_id,
        );
    }
  }

  /** Processes keys while the slice has room; returns the last one it finished. */
  processSome(keys) {
    let last;
    for (const key of keys) {
      if (!this.room()) {
        if (this.has("stale-lookahead")) this.remembered.set(key, this.derive(key));
        continue;
      }
      this.project(key, this.remembered.get(key) ?? this.derive(key));
      this.remembered.delete(key);
      this.used += 1;
      last = key;
    }
    return last;
  }

  rememberAllAtStart(cursor, keys) {
    if (!this.has("facts-at-start") || cursor) return;
    this.remembered.clear();
    for (const key of keys()) this.remembered.set(key, this.derive(key));
  }

  /** The two ordered streams, each cut to what the merge can use, merged without repeats. */
  ownersAfter(cursor, limit = this.limits.units + this.limits.readAhead) {
    const streams = [["source", "id"]];
    if (!this.has("facts-only")) streams.push(["path_row", "session_id"]);
    if (!this.has("facts-only") && !this.has("rows-only")) streams.push(["oversize", "session_id"]);
    // One seek per owner, not DISTINCT: an owner's rows are passed over, not read.
    const next = ([table, column], after) => {
      this.work.keysRead += 1;
      return this.get(`SELECT ${column} AS id FROM ${table} WHERE ${column} > ? ORDER BY ${column} LIMIT 1`, after)?.id;
    };
    const heads = streams.map((stream) => next(stream, cursor ?? ""));
    const owners = [];
    while (owners.length < limit) {
      const least = heads.filter((head) => head !== undefined).sort(compareSqlText)[0];
      if (least === undefined) break;
      owners.push(least);
      for (const [index, stream] of streams.entries()) if (heads[index] === least) heads[index] = next(stream, least);
    }
    return owners;
  }

  /** D(owner) from the facts as they are in this transaction: { rows sorted by path, oversizeIn }. */
  derive(owner) {
    const source = this.get(
      `SELECT s.group_id, s.voided, g.label, octet_length(s.items_json) AS bytes
       FROM source s LEFT JOIN grp g ON g.id = s.group_id WHERE s.id = ?`,
      owner,
    );
    if (!source || source.voided || source.label === null) return { rows: [] };
    if (source.bytes > this.limits.maxBytes) return { rows: [], oversizeIn: source.group_id };
    this.work.jsonBytes += source.bytes;
    const values = new Map();
    let items = 0;
    for (const item of this.all(
      `SELECT value ->> 'path' AS path, value ->> 'value' AS value
       FROM json_each((SELECT items_json FROM source WHERE id = ?))`,
      owner,
    )) {
      items += 1;
      const path = spelled(item.path);
      if (path !== "") values.set(path, Math.max(values.get(path) ?? item.value, item.value));
      if ((this.has("limit-on-raw-items") ? items : values.size) > this.limits.maxRows) break;
    }
    this.work.jsonItems += items;
    if ((this.has("limit-on-raw-items") ? items : values.size) > this.limits.maxRows)
      return { rows: [], oversizeIn: this.has("oversize-unmarked") ? undefined : source.group_id };
    const rows = [...values].map(([path, value]) => ({ path, value, label: source.label }));
    return { rows: rows.sort((left, right) => compareSqlText(left.path, right.path)) };
  }

  /** Delete = O \ D, Insert = D \ O, Update = { x in both | O(x) ≠ D(x) }; an equal row costs no write. */
  project(owner, { rows: wanted, oversizeIn }) {
    const stored = this.all(
      "SELECT path_exact AS path, value, label FROM path_row WHERE session_id = ? ORDER BY path_exact",
      owner,
    );
    this.work.rowsRead += stored.length;
    const remove = (row) =>
      this.has("delete-by-path")
        ? this.write("DELETE FROM path_row WHERE path_exact = ?", row.path)
        : this.write("DELETE FROM path_row WHERE session_id = ? AND path_exact = ?", owner, row.path);
    const insert = (row) => this.write("INSERT INTO path_row VALUES(?, ?, ?, ?)", owner, row.path, row.value, row.label);
    if (this.has("rewrite-all")) {
      stored.forEach(remove);
      wanted.forEach(insert);
    } else
      for (let o = 0, d = 0; o < stored.length || d < wanted.length;) {
        const [old, now] = [stored[o], wanted[d]];
        const order = !old ? 1 : !now ? -1 : compareSqlText(old.path, now.path);
        this.work.comparisons += 1;
        if (order < 0) remove(old);
        else if (order > 0) insert(now);
        else if (!this.has("keys-only") && (old.value !== now.value || old.label !== now.label))
          this.write(
            "UPDATE path_row SET value = ?, label = ? WHERE session_id = ? AND path_exact = ?",
            now.value,
            now.label,
            owner,
            now.path,
          );
        if (order <= 0) o += 1;
        if (order >= 0) d += 1;
      }
    if (oversizeIn === undefined) this.run("DELETE FROM oversize WHERE session_id = ?", owner);
    else
      this.run(
        `INSERT INTO oversize VALUES(?, ?) ON CONFLICT DO UPDATE SET group_id = excluded.group_id
         WHERE group_id <> excluded.group_id`,
        owner,
        oversizeIn,
      );
  }

  /** last_revision = (lowest revision still queued) - 1, or the newest one. */
  settleRevision() {
    this.run("UPDATE meta SET last_revision = coalesce((SELECT min(revision) FROM queue) - 1, revision)");
  }

  hasWork({ beyondState = false } = {}) {
    return (
      this.get(
        `SELECT build_from IS NOT NULL OR EXISTS(SELECT 1 FROM queue) OR EXISTS(SELECT 1 FROM walk)
           OR (state <> 'ready' AND ?) AS more FROM meta`,
        beyondState ? 0 : 1,
      ).more === 1
    );
  }

  writeFact(changes) {
    this.db.exec("BEGIN IMMEDIATE");
    this.run("UPDATE meta SET revision = revision + 1");
    const { revision, build_cursor: built } = this.meta();
    for (const change of changes) {
      const kind = change.source === undefined ? "group" : "source";
      const key = change.source ?? change.group;
      if (kind === "group")
        this.run("INSERT INTO grp VALUES(?, ?) ON CONFLICT DO UPDATE SET label = excluded.label", key, change.label);
      else if (change.removed) this.run("DELETE FROM source WHERE id = ?", key);
      else
        this.run(
          `INSERT INTO source VALUES(?, ?, ?, ?) ON CONFLICT DO UPDATE
           SET group_id = excluded.group_id, voided = excluded.voided, items_json = excluded.items_json`,
          key,
          change.group,
          change.voided ? 1 : 0,
          JSON.stringify(change.items),
        );
      if (this.has("walked-is-done") && kind === "source") {
        const walked = this.get("SELECT position FROM walk WHERE group_id = ?", change.group ?? "")?.position;
        if ([built, walked].some((cursor) => cursor && compareSqlText(key, cursor) <= 0)) continue;
      }
      this.run("INSERT OR IGNORE INTO queue VALUES(?, ?, ?)", revision, kind, key);
    }
    this.db.exec("COMMIT");
    return revision;
  }

  /** Whatever was queued or walking is older than build_from, and every owner is about to be recomputed. */
  startRebuild(leftovers = []) {
    this.db.exec("BEGIN IMMEDIATE");
    for (const { owner, path, value, label, marker } of leftovers)
      if (marker) this.run("INSERT OR REPLACE INTO oversize VALUES(?, ?)", owner, marker);
      else this.run("INSERT OR REPLACE INTO path_row VALUES(?, ?, ?, ?)", owner, path, value, label);
    this.run("DELETE FROM queue");
    this.run("DELETE FROM walk");
    this.run("UPDATE meta SET state = 'building', build_from = revision, build_cursor = NULL");
    this.db.exec("COMMIT");
  }

  readState() {
    return this.reading(() => {
      const meta = this.meta();
      const walks = this.all("SELECT group_id AS 'group', position FROM walk ORDER BY group_id");
      const { queued } = this.get("SELECT count(*) AS queued FROM queue");
      return {
        state: meta.state,
        revision: meta.revision,
        lastRevision: meta.last_revision,
        buildCursor: meta.build_cursor,
        buildFrom: meta.build_from,
        queued,
        walks,
        current:
          meta.state === "ready" && queued === 0 && (walks.length === 0 || this.has("current-ignores-walk")),
      };
    });
  }

  snapshot() {
    return this.reading(() => ({
      groups: this.all("SELECT id, label FROM grp ORDER BY id"),
      sources: this.all("SELECT * FROM source ORDER BY id").map((row) => ({
        id: row.id,
        group: row.group_id,
        voided: row.voided === 1,
        items: JSON.parse(row.items_json),
      })),
      rows: this.all("SELECT session_id AS owner, path_exact AS path, value, label FROM path_row ORDER BY 1, 2"),
      incomplete: this.all("SELECT DISTINCT group_id AS id FROM oversize ORDER BY 1").map((row) => row.id),
    }));
  }

  close() {
    this.db.close();
  }

  reading(read) {
    this.db.exec("BEGIN");
    try {
      return read();
    } finally {
      this.db.exec("COMMIT");
    }
  }

  meta() {
    return this.get("SELECT * FROM meta");
  }

  resetWork() {
    this.work = Object.fromEntries(WORK.map((name) => [name, 0]));
  }

  write(sql, ...values) {
    this.work.rowsWritten += Number(this.run(sql, ...values).changes);
  }

  run(sql, ...values) {
    return this.statement(sql, values).run(...values);
  }

  get(sql, ...values) {
    return this.statement(sql, values).get(...values);
  }

  all(sql, ...values) {
    return this.statement(sql, values).all(...values);
  }

  statement(sql, values) {
    this.work.statements += 1;
    this.onStatement?.(sql, values);
    if (!this.prepared.has(sql)) this.prepared.set(sql, this.db.prepare(sql));
    return this.prepared.get(sql);
  }
}
