// The two rules as code the patched product calls (product.mjs says where).
//
//   blocked(x)  =  (table(x), id(x)) in deletion_record  or  blocked(a parent of x, by the ids the file states)
//   logical     =  column ?? cleared_refs
//   column      =  the row `logical` names is here ? logical : NULL, and `logical` goes to cleared_refs
//
// `rules.wrong` turns one part off or replaces it, for the versions that must fail.
import { classify, clearedGroups, parentsOf, recordedTables, WRITE_ONCE } from "./schema-classes.mjs";

export const rules = { wrong: new Set(), steps: 0, lastBlocked: undefined };
globalThis.p40Rules = rules;

/** Runs a statement and adds its VM steps to `rules.steps`. */
function all(db, sql, ...values) {
  const statement = db.prepare(sql);
  const rows = statement.all(...values);
  rules.steps += statement.stat?.("vmStep") ?? 0;
  return rows;
}

export function install(db) {
  const recorded = recordedTables(db);
  const groups = clearedGroups(db);
  db.exec(`CREATE TABLE IF NOT EXISTS deletion_record (tbl TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (tbl, id)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS cleared_refs (
      tbl TEXT NOT NULL, id TEXT NOT NULL, col TEXT NOT NULL, value TEXT NOT NULL, at TEXT, PRIMARY KEY (tbl, id, col)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS cleared_refs_value ON cleared_refs (value);`);
  const insert = rules.wrong.has("plain insert") ? "INSERT" : "INSERT OR IGNORE";
  for (const table of recorded)
    db.exec(`CREATE TRIGGER IF NOT EXISTS record_deleted_${table} AFTER DELETE ON ${table} BEGIN
      ${insert} INTO deletion_record VALUES ('${table}', OLD.id); END`);
  for (const { table, columns } of groups) {
    // The life of an entry is the life of its row, and it ends when the column has a value again.
    db.exec(`CREATE TRIGGER IF NOT EXISTS ref_gone_${table}_${columns[0]} AFTER DELETE ON ${table} BEGIN
        DELETE FROM cleared_refs WHERE tbl = '${table}' AND id = OLD.id AND col = '${columns[0]}'; END;
      CREATE TRIGGER IF NOT EXISTS ref_set_${table}_${columns[0]} AFTER UPDATE OF ${columns.join(", ")} ON ${table}
        WHEN ${columns.map((c) => `NEW.${c} IS NOT NULL`).join(" OR ")} BEGIN
        DELETE FROM cleared_refs WHERE tbl = '${table}' AND id = NEW.id AND col = '${columns[0]}'; END;`);
  }
}

/** The deletion records of a database from before: a deleted project has its own id alone, a row that is back has none. */
export function convertOldRecords(db) {
  const live = rules.wrong.has("convert live rows")
    ? () => "1"
    : (table, column) => `${column} NOT IN (SELECT id FROM ${table})`;
  db.exec(`INSERT OR IGNORE INTO deletion_record SELECT 'projects', project_id FROM project_deletion_audit WHERE ${live("projects", "project_id")};
    INSERT OR IGNORE INTO deletion_record SELECT 'sessions', session_id FROM session_deletion_audit WHERE ${live("sessions", "session_id")};
    INSERT OR IGNORE INTO deletion_record SELECT 'knowledge_pages', page_id FROM knowledge_page_deletion_audit WHERE ${live("knowledge_pages", "page_id")};`);
}

export function takeBack(db, rows) {
  const remove = db.prepare("DELETE FROM deletion_record WHERE tbl = ? AND id = ?");
  for (const [table, id] of rows) remove.run(table, id);
}

const cache = new WeakMap();
function schemaOf(db) {
  if (!cache.has(db))
    cache.set(db, {
      recorded: classify(db)
        .filter((c) => c.kind === "project" || c.kind === "direct")
        .map((c) => c.table),
      parents: parentsOf(db),
      groups: clearedGroups(db),
    });
  return cache.get(db);
}
const groupsOf = (db, table) =>
  schemaOf(db).groups.filter(
    (g) => g.table === table && !(rules.wrong.has("formula list as written") && g.columns[0] === "supersedes_id"),
  );

// ---- blocked rows

/** `rename(table, id)`: only a wrong version uses it, to look a parent up by the id it is mapped to. */
export function blockedIds(db, tables, rename = (_table, id) => id) {
  const { recorded, parents } = schemaOf(db);
  const upOf = (table, row) => {
    if (rules.wrong.has("own id alone")) return [];
    const up = parents[table](row);
    return rules.wrong.has("foreign keys alone") &&
      ["void_audit", "attention_preferences", "agent_review_request_items"].includes(table)
      ? up.filter(([target]) => target === "projects" || target === "agent_review_requests")
      : up;
  };
  const asked = new Map(recorded.map((table) => [table, new Set()]));
  const byId = new Map();
  for (const [table, rows] of Object.entries(tables)) {
    byId.set(table, new Map(rows.map((row) => [String(row.id), row])));
    for (const row of rows) {
      asked.get(table)?.add(rename(table, String(row.id)));
      for (const [target, id] of upOf(table, row)) asked.get(target)?.add(rename(target, id));
    }
  }
  // One query a recorded table, whatever the number of rows; O(log n) of the record a distinct id.
  const named = new Map();
  for (const [table, ids] of asked) {
    if (ids.size === 0) continue;
    const rows = all(
      db,
      "SELECT r.id FROM json_each(?) ids CROSS JOIN deletion_record r ON r.tbl = ? AND r.id = ids.value",
      JSON.stringify([...ids]),
      table,
    );
    named.set(table, new Set(rows.map(({ id }) => id)));
  }
  const memo = new Map();
  const blocked = (table, id, row = byId.get(table)?.get(id)) => {
    const key = `${table} ${id}`;
    if (!memo.has(key))
      memo.set(
        key,
        (named.get(table)?.has(rename(table, id)) ?? false) ||
          (row !== undefined && upOf(table, row).some(([target, up]) => blocked(target, up))),
      );
    return memo.get(key);
  };
  return new Map(
    Object.entries(tables).map(([table, rows]) => [
      table,
      new Set(rows.map((row) => String(row.id)).filter((id) => blocked(table, id))),
    ]),
  );
}

rules.filter = (db, tables) => {
  const rename = rules.wrong.has("mapped ids") ? mappedProject(db, tables.projects) : undefined;
  const ids = blockedIds(db, tables, rename);
  rules.lastBlocked = ids;
  for (const [table, blocked] of ids)
    if (blocked.size > 0) tables[table] = tables[table].filter((row) => !blocked.has(String(row.id)));
};
function mappedProject(db, projects) {
  const local = db.prepare("SELECT id FROM projects WHERE root_path = ?");
  const to = new Map(projects.map((row) => [row.id, local.get(row.root_path)?.id ?? row.id]));
  return (table, id) => (table === "projects" ? (to.get(id) ?? id) : id);
}

// ---- references

/** Lays the entries over rows read from the database: their logical values. */
rules.overlay = (db, table, rows) => {
  const groups = groupsOf(db, table);
  if (groups.length === 0 || rows.length === 0 || rules.wrong.has("no record")) return rows;
  const entries = all(db, "SELECT id, col, value, at FROM cleared_refs WHERE tbl = ?", table);
  if (entries.length === 0) return rows;
  const byRow = new Map();
  for (const entry of entries) byRow.set(entry.id, [...(byRow.get(entry.id) ?? []), entry]);
  return rows.map((row) => {
    const mine = byRow.get(String(row.id));
    if (!mine) return row;
    const out = { ...row };
    for (const { col, value, at } of mine) {
      const { columns } = groups.find((g) => g.columns[0] === col);
      if (columns.some((c) => (row[c] ?? null) !== null)) continue;
      out[columns[0]] = value;
      if (columns[1]) out[columns[1]] = at;
    }
    return out;
  });
};
rules.overlayExport = (db, table, row) =>
  rules.wrong.has("export the column") ? row : rules.overlay(db, table, [row])[0];

/** What the dependency check sees: a reference is never a reason to refuse a row. */
rules.withoutRefs = (db, table, row) => {
  if (rules.wrong.has("refuse a missing reference")) return { ...row };
  const out = { ...row };
  for (const { columns } of groupsOf(db, table)) for (const column of columns) out[column] = null;
  return out;
};
rules.writeOnce = (table, row, stored) => {
  const columns = rules.wrong.has("no fill") ? [] : (WRITE_ONCE[table] ?? []);
  if (stored) for (const column of columns) row[column] ??= stored[column] ?? null;
  return columns;
};

function available(db, { target }, id, projectId) {
  return target === "sessions"
    ? db.prepare("SELECT 1 FROM sessions WHERE id = ? AND project_id = ?").get(id, projectId) !== undefined
    : db.prepare(`SELECT 1 FROM ${target} WHERE id = ?`).get(id) !== undefined;
}
function store(db, group, id, value, at) {
  if (rules.wrong.has("no record")) return;
  db.prepare("INSERT OR REPLACE INTO cleared_refs VALUES (?, ?, ?, ?, ?)").run(
    group.table,
    id,
    group.columns[0],
    value,
    at ?? null,
  );
}
const forget = (db, group, id) =>
  db.prepare("DELETE FROM cleared_refs WHERE tbl = ? AND id = ? AND col = ?").run(group.table, id, group.columns[0]);

/** A planned row as its columns take it, and the write of what they do not. */
rules.split = (table, row) => {
  const db = rules.db;
  const out = { ...row };
  const later = [];
  for (const group of groupsOf(db, table)) {
    const [column, second] = group.columns;
    const value = row[column];
    const id = String(row.id);
    if (typeof value === "string" && !available(db, group, value, row.project_id)) {
      for (const c of group.columns) out[c] = null;
      later.push(() => store(db, group, id, value, second && row[second]));
    } else later.push(() => forget(db, group, id));
  }
  return { row: out, after: () => later.forEach((run) => run()) };
};

/** Every entry whose row is here again goes back to its column. */
rules.putBack = (db) => {
  if (rules.wrong.has("never put back")) return;
  for (const group of schemaOf(db).groups) {
    const rows = db
      .prepare("SELECT id, value, at FROM cleared_refs WHERE tbl = ? AND col = ?")
      .all(group.table, group.columns[0]);
    for (const { id, value, at } of rows) {
      const { project_id: projectId } = db.prepare(`SELECT project_id FROM ${group.table} WHERE id = ?`).get(id);
      if (!available(db, group, value, projectId)) continue;
      const [column, second] = group.columns;
      db.prepare(`UPDATE ${group.table} SET ${column} = ?${second ? `, ${second} = ?` : ""} WHERE id = ?`).run(
        value,
        ...(second ? [at] : []),
        id,
      );
      forget(db, group, id);
    }
  }
};

/** Before the deletion of a Session empties the columns that name it. */
rules.beforeClearing = (db, sessionId) => {
  if (rules.wrong.has("no record")) return;
  for (const { table, columns, target } of schemaOf(db).groups)
    if (target === "sessions")
      db.prepare(
        `INSERT OR REPLACE INTO cleared_refs SELECT '${table}', id, '${columns[0]}', ${columns[0]}, ${columns[1] ?? "NULL"} FROM ${table} WHERE ${columns[0]} = ?`,
      ).run(sessionId);
};

/** The confirmation a Knowledge record states once its Session is gone, for the audit's "before". */
rules.confirmationBefore = (db, knowledge) => {
  if (rules.wrong.has("audit the column") || knowledge.lastConfirmedAt) return {};
  const entry = db
    .prepare(
      "SELECT value, at FROM cleared_refs WHERE tbl = 'knowledge' AND id = ? AND col = 'last_confirmed_session_id'",
    )
    .get(knowledge.id);
  return entry ? { lastConfirmedSessionId: entry.value, lastConfirmedAt: entry.at } : {};
};
/** A withdrawal that goes back to the confirmation of a Session that is not here. */
rules.afterRevert = (db, id, before, here) => {
  if (before.lastConfirmedSessionId && !here)
    store(
      db,
      { table: "knowledge", columns: ["last_confirmed_session_id"] },
      id,
      before.lastConfirmedSessionId,
      before.lastConfirmedAt,
    );
};
