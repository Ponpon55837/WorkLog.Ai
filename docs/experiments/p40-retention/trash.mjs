// C: a prototype of the separate file for deleted Sessions. A library; run trash-check.mjs.
//
// One ledger row in the main database decides everything; the trash file only holds the text:
//   restorable(d) <=> ledger(d) = 'kept' and d is in the trash file
//   a trash entry with any other ledger answer (none, restored, purged) is left over and is removed
//   except one the ledger does not know because a backup was restored since: it is taken over (see recover)
//   'kept' without an entry <=> a purge that did not finish; doing it again finishes it
// Orders (each step can be done again):
//   delete:  entry committed to the trash file -> main: delete + ledger 'kept', one transaction
//   restore: main: rows back + ledger 'restored', one transaction -> entry removed
//   purge:   entry removed -> main file scrubbed -> ledger 'purged'
import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { runImmediateTransaction } from "../../../packages/storage/dist/sqlite-transaction.js";

export const DAY_MS = 86_400_000;
/** Assigned by the database's own triggers, which refuse a given value: a restored row gets new ones. */
const STAMPS = new Set(["walk_seq", "change_seq"]);
/** What an entry leaves out: those, and a project's own time of last change, which an undo moves like any other write. */
const leftOut = (table, name) => STAMPS.has(name) || (table === "projects" && name === "updated_at");
/** Rebuilt from the records by the product, or a counter or log that only moves forward. */
export const derived = (table) =>
  /^(search_|related_work_|sqlite_|trash_ledger$|change_revisions$|session_deletion_audit$)/.test(table);

/** Reads a changeset of SQLite's session extension (https://www.sqlite.org/session/changeset.html is its API). */
export function readChangeset(bytes) {
  const buffer = Buffer.from(bytes);
  let at = 0;
  const varint = () => {
    let value = 0;
    for (;;) {
      const byte = buffer[at++];
      value = value * 128 + (byte & 127);
      if (byte < 128) return value;
    }
  };
  const field = () => {
    const type = buffer[at++];
    if (type === 0) return undefined;
    if (type === 5) return null;
    if (type === 1 || type === 2) {
      const value = type === 1 ? Number(buffer.readBigInt64BE(at)) : buffer.readDoubleBE(at);
      at += 8;
      return value;
    }
    const length = varint();
    at += length;
    // Only the search index's own tables hold blobs; undoOf leaves those out and refuses one anywhere else.
    if (type === 4) return buffer.subarray(at - length, at);
    return buffer.toString("utf8", at - length, at);
  };
  const changes = [];
  let table;
  let keys;
  const record = () => keys.map(field);
  while (at < buffer.length) {
    const op = buffer[at++];
    if (op === 0x54) {
      keys = Array.from({ length: varint() }, () => 0).map(() => buffer[at++]);
      const end = buffer.indexOf(0, at);
      table = buffer.toString("utf8", at, end);
      at = end + 1;
      continue;
    }
    at += 1; // whether a trigger or a foreign key made it: both count here
    if (op === 9) changes.push({ op: "delete", table, keys, old: record() });
    else if (op === 18) changes.push({ op: "insert", table, keys, new: record() });
    else if (op === 23) changes.push({ op: "update", table, keys, old: record(), new: record() });
    else throw new Error(`Unknown change ${op}`);
  }
  return changes;
}

/** What puts back everything a delete changed: rows to insert, and cells to set back if nobody changed them since. */
function undoOf(db, changes) {
  const names = new Map();
  const columns = (table) => {
    if (!names.has(table))
      names.set(
        table,
        db
          .prepare(`SELECT name FROM pragma_table_info(?)`)
          .all(table)
          .map(({ name }) => name),
      );
    return names.get(table);
  };
  const undo = { rows: [], cells: [] };
  for (const change of changes) {
    if (derived(change.table)) continue;
    if ([...(change.old ?? []), ...(change.new ?? [])].some((value) => value instanceof Uint8Array))
      throw new Error(`A blob in ${change.table}: an entry keeps text and numbers only.`);
    const list = columns(change.table);
    const pick = (values, keep) =>
      Object.fromEntries(list.flatMap((name, index) => (keep(name, index) ? [[name, values[index]]] : [])));
    if (change.op === "delete") {
      undo.rows.push({ table: change.table, row: pick(change.old, (name) => !leftOut(change.table, name)) });
    } else if (change.op === "update") {
      const moved = (name, index) =>
        !change.keys[index] && change.old[index] !== undefined && !leftOut(change.table, name);
      const before = pick(change.old, moved);
      if (Object.keys(before).length === 0) continue;
      const key = pick(change.old, (_, index) => change.keys[index]);
      undo.cells.push({ table: change.table, key, before, after: pick(change.new, moved) });
    } else throw new Error(`A delete that adds a row to ${change.table}: decide what its undo does.`);
  }
  return undo;
}

export class TrashRefused extends Error {}

export class Trash {
  /** `wrong` names a deliberately wrong version; `at(point)` lets a test stop the process at a point. */
  constructor(store, path, { wrong, at = () => {}, scrub = true } = {}) {
    Object.assign(this, { store, db: store.databaseHandle, path, wrong, at, scrub });
    this.db.exec(`CREATE TABLE IF NOT EXISTS trash_ledger (
      deletion_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, deleted_at TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('kept', 'restored', 'purged')))`);
    this.trash = new DatabaseSync(path, { timeout: 0 });
    // A rollback journal, not a WAL: when a delete has committed, the file alone is all there is to look at.
    this.trash.exec(`PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL;
      PRAGMA secure_delete = ${wrong === "trash-without-secure-delete" ? "OFF" : "ON"};
      CREATE TABLE IF NOT EXISTS entries (
        deletion_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, schema_version INTEGER NOT NULL, undo_json TEXT NOT NULL,
        deleted_at TEXT NOT NULL, database_id TEXT NOT NULL)`);
  }

  close() {
    this.trash.close();
  }

  #ledger(deletionId) {
    return this.db.prepare("SELECT state FROM trash_ledger WHERE deletion_id = ?").get(deletionId)?.state;
  }

  #schemaVersion() {
    return this.db.prepare("SELECT max(version) AS version FROM schema_migrations").get().version;
  }

  /** A restored backup is another database, with an earlier ledger: the product gives it a new id. */
  #databaseId() {
    return this.db.prepare("SELECT database_id AS id FROM change_revisions").get().id;
  }

  #drop(deletionId) {
    this.trash.prepare("DELETE FROM entries WHERE deletion_id = ?").run(deletionId);
  }

  delete(sessionId, now = new Date()) {
    const deletionId = randomUUID();
    const save = (undo) =>
      this.trash
        .prepare("INSERT INTO entries VALUES (?, ?, ?, ?, ?, ?)")
        .run(deletionId, sessionId, this.#schemaVersion(), JSON.stringify(undo), now.toISOString(), this.#databaseId());
    let undo;
    runImmediateTransaction(this.db, () => {
      const recorder = this.db.createSession();
      try {
        // The product's own delete, nested in this transaction: what it changed is recorded, not listed by hand.
        this.store.deleteSession(sessionId);
        undo = undoOf(this.db, readChangeset(recorder.changeset()));
      } finally {
        recorder.close();
      }
      this.db
        .prepare("INSERT INTO trash_ledger VALUES (?, ?, ?, 'kept')")
        .run(deletionId, sessionId, now.toISOString());
      if (this.wrong !== "main-first") save(undo);
      this.at("delete: entry saved, main not committed");
    });
    this.at("delete: main committed");
    if (this.wrong === "main-first") save(undo);
    return deletionId;
  }

  restorable() {
    return this.trash
      .prepare("SELECT deletion_id, session_id FROM entries ORDER BY rowid")
      .all()
      .filter(({ deletion_id: id, session_id: session }) =>
        this.wrong === "judge-by-session"
          ? !this.db.prepare("SELECT 1 FROM sessions WHERE id = ?").get(session)
          : this.#ledger(id) === "kept",
      )
      .map(({ deletion_id: id }) => id);
  }

  restore(deletionId) {
    const entry = this.trash.prepare("SELECT * FROM entries WHERE deletion_id = ?").get(deletionId);
    if (this.#ledger(deletionId) === "restored") {
      this.#drop(deletionId);
      return { skipped: [] };
    }
    if (!entry || this.#ledger(deletionId) !== "kept") throw new TrashRefused("not in the trash");
    if (entry.schema_version !== this.#schemaVersion()) throw new TrashRefused("saved by another schema version");
    if (this.wrong === "restore-trash-first") {
      this.#drop(deletionId);
      this.at("restore: entry removed first");
    }
    const { rows, cells } = JSON.parse(entry.undo_json);
    const putBack = (dropOrphans) => {
      const skipped = [];
      runImmediateTransaction(this.db, () => {
        this.db.exec("PRAGMA defer_foreign_keys = ON");
        for (const { table, row } of rows) {
          const names = Object.keys(row);
          this.db
            .prepare(`INSERT INTO "${table}" (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
            .run(...Object.values(row));
        }
        for (const { table, key, before, after } of cells) {
          const both = { ...key, ...after };
          const set = Object.keys(before).map((name) => `"${name}" = ?`);
          const where = Object.keys(both).map((name) => `"${name}" IS ?`);
          const done = this.db
            .prepare(`UPDATE "${table}" SET ${set.join(", ")} WHERE ${where.join(" AND ")}`)
            .run(...Object.values(before), ...Object.values(both));
          if (Number(done.changes) !== 1) skipped.push(`${table}.${Object.keys(before).join("+")}`);
        }
        // Asked again inside the transaction: another process may have cleared or restored it since the first look.
        const { changes } = this.db
          .prepare("UPDATE trash_ledger SET state = 'restored' WHERE deletion_id = ? AND state = 'kept'")
          .run(deletionId);
        if (Number(changes) !== 1) throw new TrashRefused("not in the trash any more");
        if (dropOrphans) skipped.push(...this.#dropOrphans([...new Set(rows.map(({ table }) => table))]));
        this.at("restore: rows back, main not committed");
      });
      return skipped;
    };
    let skipped;
    try {
      skipped = putBack(false);
    } catch (error) {
      if (!/constraint failed/i.test(error.message)) throw error;
      if (!/FOREIGN KEY/.test(error.message)) throw new TrashRefused(error.message);
      skipped = putBack(true);
    }
    this.at("restore: main committed");
    this.#drop(deletionId);
    this.store.syncSearchIndex();
    return { skipped };
  }

  /** Rows just put back whose other end is gone (a link to a Session that was deleted too): removed and reported. */
  #dropOrphans(tables) {
    const dropped = [];
    for (let again = true; again;) {
      again = false;
      for (const table of tables)
        for (const { rowid, parent } of this.db.prepare(`PRAGMA foreign_key_check("${table}")`).all()) {
          if (table === "sessions" || rowid === null) throw new TrashRefused(`${table} needs a row of ${parent}`);
          const { changes } = this.db.prepare(`DELETE FROM "${table}" WHERE rowid = ?`).run(rowid);
          if (Number(changes) > 0) dropped.push(`${table} (${parent} is gone)`);
          again = true;
        }
    }
    return dropped;
  }

  purge(deletionId) {
    const settle = () =>
      this.db
        .prepare("UPDATE trash_ledger SET state = 'purged' WHERE deletion_id = ? AND state = 'kept'")
        .run(deletionId);
    if (this.wrong === "ledger-first") {
      settle();
      this.at("purge: ledger says purged");
    }
    this.#drop(deletionId);
    this.at("purge: entry removed");
    if (this.scrub) this.#scrubMain();
    this.at("purge: main scrubbed");
    settle();
  }

  #scrubMain() {
    this.db.prepare("INSERT INTO search_fts(search_fts) VALUES ('optimize')").all();
    this.db.exec("VACUUM");
    const { busy } = this.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    if (busy) throw new TrashRefused("someone is reading the database: not cleared yet");
  }

  /** Everything deleted `days` or more ago, its text and nothing else; safe to run at any time, again and again. */
  expire(now, days = 30) {
    const until = new Date(now.getTime() - days * DAY_MS).toISOString();
    const due = this.db
      .prepare("SELECT deletion_id AS id FROM trash_ledger WHERE state = 'kept' AND deleted_at <= ?")
      .all(until);
    due.forEach(({ id }) => this.purge(id));
    return due.length;
  }

  /** After a start: removes left-over entries and finishes unfinished purges. Returns false when a delete is under way. */
  recover() {
    const sweep = () => {
      const here = this.#databaseId();
      const entries = this.trash
        .prepare("SELECT deletion_id AS id, session_id, deleted_at, database_id FROM entries")
        .all();
      for (const { id, session_id: session, deleted_at: at, database_id: from } of entries) {
        const known = this.#ledger(id);
        const inMain = this.db.prepare("SELECT 1 FROM sessions WHERE id = ?").get(session) !== undefined;
        // The ledger of a restored backup does not know this delete. That is no sign of a left-over entry: the entry may
        // be the only copy. It is taken over, unless the backup brought the Session back.
        if (known === undefined && from !== here && !inMain && this.wrong !== "sweep-after-backup-restore")
          this.db.prepare("INSERT INTO trash_ledger VALUES (?, ?, ?, 'kept')").run(id, session, at);
        else if (known !== "kept") this.#drop(id);
      }
    };
    if (this.wrong === "recover-without-lock") sweep();
    else {
      // The main write lock: a delete saves its entry before it commits the ledger row, so without the lock its entry
      // reads as left over.
      try {
        runImmediateTransaction(this.db, sweep);
      } catch (error) {
        if (/locked|busy/i.test(error.message)) return false;
        throw error;
      }
    }
    const has = this.trash.prepare("SELECT 1 FROM entries WHERE deletion_id = ?");
    for (const { id } of this.db.prepare("SELECT deletion_id AS id FROM trash_ledger WHERE state = 'kept'").all())
      if (!has.get(id)) this.purge(id);
    return true;
  }
}
