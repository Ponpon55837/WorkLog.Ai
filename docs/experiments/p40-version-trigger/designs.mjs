// Ways to give a row its version v = (ver_n, ver_a) and the one before, prev = (prev_n, prev_a), on the baseline's real
// schema. Each design installs itself on an open database and says how a local write and an import write are made.
import { LOCAL_DERIVED_FIELDS, PROJECT_DATA_EXPORT_COLUMNS } from "./lib.mjs";

export const TABLES = ["sessions", "knowledge", "session_decisions", "outstanding_items", "knowledge_pages"];
export const VERSION = ["ver_n", "ver_a", "prev_n", "prev_a"];
const TIMESTAMPS = ["created_at", "updated_at", "content_updated_at"];

/** Content = the exported columns less the ones each side derives for itself and the write timestamps. */
export const contentColumns = (table) =>
  PROJECT_DATA_EXPORT_COLUMNS[table].filter(
    (column) => column !== "id" && !TIMESTAMPS.includes(column) && !(LOCAL_DERIVED_FIELDS[table] ?? []).includes(column),
  );

/** References a permanent deletion empties while their row stays. A pair is emptied as one value. */
export const CLEARED = {
  knowledge: ["session_id"],
  session_decisions: ["knowledge_id", "review_request_id"],
  knowledge_pages: ["checked_through_session_id"],
};
export const CLEARED_PAIR = { knowledge: ["last_confirmed_session_id", "last_confirmed_at"] };

/**
 * Whether a write changed content. `next(column)` and `past(column)` are the SQL of the new and the old value.
 * A single reference that becomes NULL is a clearing. The pair is a clearing only when it named a Session: a manual
 * confirmation (a time without a Session) that a person withdraws is a change of content.
 */
export function changedSql(table, next = (c) => `NEW.${c}`, past = (c) => `OLD.${c}`, { op = "IS NOT", clearing = "group" } = {}) {
  const single = clearing === "none" ? [] : (CLEARED[table] ?? []);
  const pair = clearing === "none" ? [] : (CLEARED_PAIR[table] ?? []);
  const differs = (c) => `${next(c)} ${op} ${past(c)}`;
  const terms = contentColumns(table)
    .filter((c) => !single.includes(c) && !pair.includes(c))
    .map(differs);
  for (const c of single) terms.push(`(${differs(c)} AND ${next(c)} IS NOT NULL)`);
  if (pair.length > 0) {
    const [session, at] = pair;
    const emptied = `${next(session)} IS NULL AND ${next(at)} IS NULL`;
    const cleared = clearing === "null-is-clearing" ? emptied : `${past(session)} IS NOT NULL AND ${emptied}`;
    terms.push(`((${differs(session)} OR ${differs(at)}) AND NOT (${cleared}))`);
  }
  return terms.join("\n      OR ");
}

const REPLICA = "(SELECT replica FROM version_local)";
const IMPORTING = "(SELECT importing FROM version_local)";
const untouched = VERSION.map((c) => `NEW.${c} IS OLD.${c}`).join(" AND ");

const local = (replica) => `CREATE TABLE version_local (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1), replica TEXT NOT NULL, importing INTEGER NOT NULL DEFAULT 0);
  INSERT INTO version_local VALUES (1, '${replica}', 0);`;
const columnsSql = (table) => `
  ALTER TABLE ${table} ADD COLUMN ver_n INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE ${table} ADD COLUMN ver_a TEXT;
  ALTER TABLE ${table} ADD COLUMN prev_n INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE ${table} ADD COLUMN prev_a TEXT;`;

/** Every AFTER UPDATE trigger of the table again, with `condition` before its own, as `stampedTableSql` does it. */
function conditionedTriggers(db, table, condition) {
  const rows = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? ORDER BY rowid")
    .all(table);
  return rows
    .filter(({ sql }) => /^CREATE\s+TRIGGER\s+\w+\s+AFTER\s+UPDATE\b/i.test(sql))
    .map(({ name, sql }) => {
      const parts = /^([\s\S]*?\bON\s+\w+)\s+(?:WHEN\s+([\s\S]*?)\s+)?BEGIN\b([\s\S]*)$/i.exec(sql);
      const [, head, when, body] = parts;
      return `DROP TRIGGER ${name}; ${head} WHEN (${condition})${when ? ` AND (${when})` : ""} BEGIN${body};`;
    })
    .join("\n");
}

/** A version is written alone (no other column with it), so no business write can move one unseen. */
function aloneGuardSql(db, table, unless = "0") {
  const others = db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map(({ name }) => name)
    .filter((name) => !VERSION.includes(name));
  return `CREATE TRIGGER trg_version_${table}_alone BEFORE UPDATE OF ${VERSION.join(", ")} ON ${table}
    WHEN NOT (${untouched}) AND NOT (${others.map((c) => `NEW.${c} IS OLD.${c}`).join(" AND ")}) AND NOT (${unless}) BEGIN
    SELECT RAISE(ABORT, 'a version is written alone');
  END;`;
}

const allocateSql = (table, when, options) => `
  CREATE TRIGGER trg_version_${table}_insert AFTER INSERT ON ${table} WHEN ${when} BEGIN
    UPDATE ${table} SET ver_n = 1, ver_a = ${REPLICA} WHERE rowid = NEW.rowid;
  END;
  CREATE TRIGGER trg_version_${table}_update AFTER UPDATE OF ${contentColumns(table).join(", ")} ON ${table}
    WHEN ${when} AND (${changedSql(table, undefined, undefined, options)}) BEGIN
    UPDATE ${table} SET prev_n = NEW.ver_n, prev_a = NEW.ver_a, ver_n = NEW.ver_n + 1, ver_a = ${REPLICA}
      WHERE rowid = NEW.rowid;
  END;`;

const placeholders = (columns) => columns.map(() => "?").join(", ");
const versionValues = ({ v, prev }) => [v[0], v[1], prev[0], prev[1]];
const readColumns = (db, table, id) => {
  const row = db.prepare(`SELECT ${VERSION.join(", ")} FROM ${table} WHERE id = ?`).get(id);
  return row && { v: [row.ver_n, row.ver_a], prev: [row.prev_n, row.prev_a] };
};
const plainUpdate = (db, table, set, where, values = {}) =>
  db
    .prepare(
      `UPDATE ${table} SET ${Object.entries(set)
        .map(([c, sql]) => `${c} = ${sql}`)
        .join(", ")} WHERE ${where}`,
    )
    .run(values);
const plainInsert = (db, table, row) =>
  db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${placeholders(Object.keys(row))})`).run(
    ...Object.values(row),
  );
const setAll = (row) =>
  Object.keys(row)
    .map((c) => `${c} = ?`)
    .join(", ");

/** The versions are columns of the row; triggers give them; an import writes the content, then the version alone. */
export const trigger = {
  name: "trigger",
  install(db, replica, options = {}) {
    db.exec(local(replica));
    for (const table of TABLES) {
      db.exec(columnsSql(table));
      if (!options.withoutCondition) db.exec(conditionedTriggers(db, table, untouched));
      db.exec(aloneGuardSql(db, table));
      db.exec(allocateSql(table, "1", options));
    }
  },
  read: readColumns,
  update: plainUpdate,
  insert: plainInsert,
  begin() {},
  end() {},
  importInsert(db, table, row, version) {
    plainInsert(db, table, row);
    this.setVersion(db, table, row.id, version);
  },
  importUpdate(db, table, id, row, version) {
    db.prepare(`UPDATE ${table} SET ${setAll(row)} WHERE id = ?`).run(...Object.values(row), id);
    this.setVersion(db, table, id, version);
  },
  setVersion(db, table, id, version) {
    db.prepare(`UPDATE ${table} SET ver_n = ?, ver_a = ?, prev_n = ?, prev_a = ? WHERE id = ?`).run(
      ...versionValues(version),
      id,
    );
  },
};

/** The same columns; a flag row set inside the import's transaction turns allocation off, so one statement is enough. */
export const flag = {
  ...trigger,
  name: "flag",
  install(db, replica, options = {}) {
    db.exec(local(replica));
    for (const table of TABLES) {
      db.exec(columnsSql(table));
      db.exec(conditionedTriggers(db, table, `(${untouched}) OR ${IMPORTING} = 1`));
      db.exec(aloneGuardSql(db, table, `${IMPORTING} = 1`));
      db.exec(allocateSql(table, `${IMPORTING} = 0`, options));
    }
  },
  begin: (db) => db.prepare("UPDATE version_local SET importing = 1").run(),
  end: (db) => db.prepare("UPDATE version_local SET importing = 0").run(),
  importInsert: (db, table, row, version) =>
    plainInsert(db, table, {
      ...row,
      ...Object.fromEntries(VERSION.map((c, index) => [c, versionValues(version)[index]])),
    }),
  importUpdate(db, table, id, row, version) {
    db.prepare(
      `UPDATE ${table} SET ${setAll(row)}, ver_n = ?, ver_a = ?, prev_n = ?, prev_a = ? WHERE id = ?`,
    ).run(...Object.values(row), ...versionValues(version), id);
  },
};

/** The versions are in their own table, so no write of one is an event of the row's table. */
export const side = {
  ...trigger,
  name: "side table",
  install(db, replica, options = {}) {
    db.exec(local(replica));
    db.exec(`CREATE TABLE row_versions (tbl TEXT NOT NULL, id TEXT NOT NULL, ver_n INTEGER NOT NULL, ver_a TEXT,
      prev_n INTEGER NOT NULL, prev_a TEXT, PRIMARY KEY (tbl, id)) WITHOUT ROWID`);
    for (const table of TABLES) {
      db.exec(`INSERT INTO row_versions SELECT '${table}', id, 0, NULL, 0, NULL FROM ${table};
        CREATE TRIGGER trg_version_${table}_insert AFTER INSERT ON ${table} BEGIN
          INSERT INTO row_versions VALUES ('${table}', NEW.id, 1, ${REPLICA}, 0, NULL);
        END;
        CREATE TRIGGER trg_version_${table}_update AFTER UPDATE OF ${contentColumns(table).join(", ")} ON ${table}
          WHEN ${changedSql(table, undefined, undefined, options)} BEGIN
          UPDATE row_versions SET prev_n = ver_n, prev_a = ver_a, ver_n = ver_n + 1, ver_a = ${REPLICA}
            WHERE tbl = '${table}' AND id = NEW.id;
        END;
        CREATE TRIGGER trg_version_${table}_delete AFTER DELETE ON ${table} BEGIN
          DELETE FROM row_versions WHERE tbl = '${table}' AND id = OLD.id;
        END;`);
    }
  },
  read(db, table, id) {
    const row = db.prepare("SELECT * FROM row_versions WHERE tbl = ? AND id = ?").get(table, id);
    return row && { v: [row.ver_n, row.ver_a], prev: [row.prev_n, row.prev_a] };
  },
  setVersion(db, table, id, version) {
    db.prepare("UPDATE row_versions SET ver_n = ?, ver_a = ?, prev_n = ?, prev_a = ? WHERE tbl = ? AND id = ?").run(
      ...versionValues(version),
      table,
      id,
    );
  },
};

/** No trigger: every write goes through one function that adds the version to its own statement. */
export const writer = {
  ...flag,
  name: "write function",
  install(db, replica) {
    db.exec(local(replica));
    for (const table of TABLES) db.exec(columnsSql(table));
  },
  begin() {},
  end() {},
  update(db, table, set, where, values = {}, options = {}) {
    // The right side of an assignment reads the row as it was, so one statement decides and writes.
    const next = (c) => (c in set ? `(${set[c]})` : c);
    const touched = contentColumns(table).some((c) => c in set);
    const changed = touched ? changedSql(table, next, (c) => c, options) : "0";
    const versions = {
      ver_n: `ver_n + 1`,
      ver_a: REPLICA,
      prev_n: "ver_n",
      prev_a: "ver_a",
    };
    const assignments = Object.entries(versions).map(([c, sql]) => [c, `CASE WHEN ${changed} THEN ${sql} ELSE ${c} END`]);
    plainUpdate(db, table, { ...set, ...(touched ? Object.fromEntries(assignments) : {}) }, where, values);
  },
  insert(db, table, row) {
    const { replica } = db.prepare("SELECT replica FROM version_local").get();
    plainInsert(db, table, { ...row, ver_n: 1, ver_a: replica });
  },
};

export const DESIGNS = [trigger, flag, side, writer];
