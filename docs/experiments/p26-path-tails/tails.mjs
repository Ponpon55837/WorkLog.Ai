// The path tails (#659), attached to the built product: tables and indexes, write maintenance, and the reads behind a
// path ranking. Nothing under packages/ changes: `TailsRepository` is a subclass of the product's SearchRepository, and
// `attach()` puts its methods on the product's prototype so that every caller (store, import, permanent deletion,
// maintenance, redaction) goes through it.
import { Buffer } from "node:buffer";
import { DatabaseSync } from "node:sqlite";
import { SearchRepository } from "../../../packages/storage/dist/search-repository.js";
import { normalizePath, pathMatchStrength } from "../../../packages/storage/dist/search-text.js";
import { runImmediateTransaction } from "../../../packages/storage/dist/sqlite-transaction.js";

export const MAX_BYTES = 4096;
export const MAX_SEGMENTS = 64;
export const DEFAULT_LIMIT = 20_000;
const PATH_WEIGHT = 4;

/**
 * Past the two bounds, or holding a NUL: substr() and length() stop at one, so no SQL over the table (a trigger, the
 * difference queries) could split such a path. octet_length and instr read the bytes.
 */
const UNINDEXABLE = (path) =>
  `(octet_length(${path}) > ${MAX_BYTES} OR octet_length(${path}) - octet_length(replace(${path}, '/', '')) >= ${MAX_SEGMENTS}
    OR instr(${path}, char(0)) > 0)`;

export const SCHEMA_SQL = `
  CREATE TABLE exp_path_tails (
    project_id TEXT NOT NULL, tail TEXT NOT NULL, head TEXT NOT NULL,
    PRIMARY KEY (project_id, tail, head)
  ) WITHOUT ROWID;
  CREATE INDEX exp_search_paths_project_path ON search_paths(project_id, path, doc_type, doc_date);
  CREATE INDEX exp_search_paths_unindexable ON search_paths(project_id, doc_type, doc_date) WHERE ${UNINDEXABLE("path")};`;

const CUTS_SQL = (path) => `WITH RECURSIVE cut(c) AS (
    SELECT 0 UNION ALL SELECT c + instr(substr(${path}, c + 1), '/') FROM cut WHERE instr(substr(${path}, c + 1), '/') > 0
  ) SELECT c FROM cut`;

/** The other way to maintain the same table: two triggers, so no statement that writes search_paths can forget it. */
export const TRIGGER_SQL = `
  CREATE TRIGGER exp_path_tails_insert AFTER INSERT ON search_paths
    WHEN NOT ${UNINDEXABLE("NEW.path")} AND NOT EXISTS (
      SELECT 1 FROM exp_path_tails WHERE project_id = NEW.project_id AND tail = NEW.path AND head = '')
  BEGIN
    INSERT OR IGNORE INTO exp_path_tails (project_id, tail, head)
      SELECT NEW.project_id, substr(NEW.path, c + 1), substr(NEW.path, 1, c) FROM (${CUTS_SQL("NEW.path")});
  END;
  CREATE TRIGGER exp_path_tails_delete AFTER DELETE ON search_paths
    WHEN NOT ${UNINDEXABLE("OLD.path")} AND NOT EXISTS (
      SELECT 1 FROM search_paths INDEXED BY exp_search_paths_project_path
      WHERE project_id = OLD.project_id AND path = OLD.path)
  BEGIN
    DELETE FROM exp_path_tails WHERE project_id = OLD.project_id AND (tail, head) IN (
      SELECT substr(OLD.path, c + 1), substr(OLD.path, 1, c) FROM (${CUTS_SQL("OLD.path")}));
  END;`;

const EXPECTED_SQL = `
  WITH RECURSIVE paths(project_id, path) AS (
      SELECT DISTINCT project_id, path FROM search_paths WHERE NOT ${UNINDEXABLE("path")}),
    cut(project_id, path, c) AS (
      SELECT project_id, path, 0 FROM paths
      UNION ALL SELECT project_id, path, c + instr(substr(path, c + 1), '/') FROM cut
        WHERE instr(substr(path, c + 1), '/') > 0),
    expected(project_id, tail, head) AS (SELECT project_id, substr(path, c + 1), substr(path, 1, c) FROM cut)`;
/** What a doctor check would run: both are empty exactly when the table is its definition over search_paths. */
export const MISSING_SQL = `${EXPECTED_SQL} SELECT * FROM expected EXCEPT SELECT project_id, tail, head FROM exp_path_tails`;
export const EXTRA_SQL = `${EXPECTED_SQL} SELECT project_id, tail, head FROM exp_path_tails EXCEPT SELECT * FROM expected`;

export function cuts(path) {
  const at = [0];
  for (let index = path.indexOf("/"); index >= 0; index = path.indexOf("/", index + 1)) at.push(index + 1);
  return at;
}

export function indexable(path) {
  if (settings.mutant === "no-limits") return true;
  return Buffer.byteLength(path) <= MAX_BYTES && cuts(path).length <= MAX_SEGMENTS && !path.includes("\0");
}

/**
 * What the experiment can break or vary. `leaks` names the sites that delete from search_paths without the table;
 * `mutant` a wrong reading or writing rule.
 */
export const settings = { mode: "code", limit: DEFAULT_LIMIT, leaks: new Set(), mutant: "", compareLeftOver: false };

const statements = new WeakMap();
function prepared(db, sql) {
  let bySql = statements.get(db);
  if (!bySql) statements.set(db, (bySql = new Map()));
  let statement = bySql.get(sql);
  if (!statement) bySql.set(sql, (statement = db.prepare(sql)));
  return statement;
}

const withTable = new WeakSet();
/** Remembered per connection once true, so the experiment's own question is not counted in every document's cost. */
export function hasTails(db) {
  if (!withTable.has(db) && db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'exp_path_tails'").get())
    withTable.add(db);
  return withTable.has(db);
}

export function addPath(db, projectId, path) {
  if (!indexable(path)) return;
  // A stored path has all of its tails or none, so its own row (head '') tells which.
  const known = prepared(db, "SELECT 1 FROM exp_path_tails WHERE project_id = ? AND tail = ? AND head = ''");
  if (known.get(projectId, path)) return;
  const insert = prepared(db, "INSERT OR IGNORE INTO exp_path_tails (project_id, tail, head) VALUES (?, ?, ?)");
  const at = cuts(path);
  if (settings.mutant === "drop-last-cut" && at.length > 1) at.pop();
  for (const cut of at) insert.run(projectId, path.slice(cut), path.slice(0, cut));
}

/** Call after the rows are deleted. */
export function dropUnusedPath(db, projectId, path) {
  if (!indexable(path)) return;
  const used = prepared(
    db,
    "SELECT 1 FROM search_paths INDEXED BY exp_search_paths_project_path WHERE project_id = ? AND path = ? LIMIT 1",
  );
  if (settings.mutant !== "drop-while-used" && used.get(projectId, path)) return;
  const remove = prepared(db, "DELETE FROM exp_path_tails WHERE project_id = ? AND tail = ? AND head = ?");
  for (const cut of cuts(path)) remove.run(projectId, path.slice(cut), path.slice(0, cut));
}

const DOCUMENT_PATHS = "SELECT DISTINCT project_id, path FROM search_paths WHERE doc_type = ? AND doc_id = ?";
const DIRTY_PATHS = `SELECT DISTINCT sp.project_id, sp.path FROM search_dirty d
  CROSS JOIN search_paths sp INDEXED BY idx_search_paths_doc ON sp.doc_type = d.doc_type AND sp.doc_id = d.doc_id`;

function deletingPaths(db, site, sql, parameters, run) {
  if (settings.mode !== "code" || settings.leaks.has(site) || !hasTails(db)) return run();
  const removed = db.prepare(sql).all(...parameters);
  const result = run();
  for (const row of removed) dropUnusedPath(db, row.project_id, row.path);
  return result;
}

/** Newest first, then the later row. */
const newer = (left, right) =>
  left.row.doc_date === right.row.doc_date ? left.row.row > right.row.row : left.row.doc_date > right.row.doc_date;

class Heap {
  items = [];

  push(item) {
    const { items } = this;
    let at = items.push(item) - 1;
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (!newer(item, items[parent])) break;
      items[at] = items[parent];
      at = parent;
    }
    items[at] = item;
  }

  pop() {
    const { items } = this;
    const top = items[0];
    const last = items.pop();
    if (items.length === 0) return top;
    let at = 0;
    for (;;) {
      let child = 2 * at + 1;
      if (child >= items.length) break;
      if (child + 1 < items.length && newer(items[child + 1], items[child])) child += 1;
      if (!newer(items[child], last)) break;
      items[at] = items[child];
      at = child;
    }
    items[at] = last;
    return top;
  }
}

const ROW = "sp.rowid AS row, sp.doc_type, sp.doc_id, sp.project_id, sp.path, sp.weight, sp.doc_date";

/**
 * The classes of one queried path, strongest first: [condition on the tails (alias t), its parameters]. A class is a
 * set of tails-table entries; the strength itself is always `pathMatchStrength` of the whole stored path.
 */
export function classesOf(queried) {
  const at = cuts(queried);
  const suffixes = at
    .slice(1)
    .slice(-MAX_SEGMENTS)
    .map((cut) => queried.slice(cut))
    .filter((suffix) => suffix !== "" && indexable(suffix));
  const own = indexable(queried);
  const classes = [
    ...(own ? [["1", "t.tail = ? AND t.head = ''", [queried]]] : []),
    ...(own && settings.mutant !== "no-stored-longer"
      ? [["0.8 stored longer", "t.tail = ? AND t.head <> ''", [queried]]]
      : []),
    ...(suffixes.length > 0 && settings.mutant !== "no-query-longer"
      ? [["0.8 query longer", "t.tail IN (SELECT value FROM json_each(?)) AND t.head = ''", [JSON.stringify(suffixes)]]]
      : []),
    ...(own
      ? [
          [
            "0.6",
            "t.tail >= ? AND t.tail < ?",
            [`${queried}/`, `${queried}${settings.mutant === "range-end" ? "/a" : "0"}`],
          ],
        ]
      : []),
  ];
  return classes;
}

/**
 * The rows one queried path matches, at most `limit` of them. An entry is one row of tails LEFT JOIN paths: a tail with
 * no row of the wanted types and dates still costs one, so a page of misses is bounded too.
 */
export function readPath(db, queried, scope, limit = settings.limit) {
  const { projects, types, from, before } = scope;
  const found = new Map();
  const work = { entries: 0, truncated: false, classes: {} };
  const all = (sql, parameters) => prepared(db, sql).all(...parameters);
  const typesJson = JSON.stringify(types ?? ["session", "knowledge"]);
  const projectsJson = JSON.stringify(projects);
  const dated = `${from === undefined ? "" : " AND sp.doc_date >= ?"}${before === undefined ? "" : " AND sp.doc_date < ?"}`;
  const dates = [from, before].filter((value) => value !== undefined);
  for (const [name, condition, parameters] of classesOf(queried)) {
    const room = limit - work.entries;
    const tails = `json_each(?) p CROSS JOIN exp_path_tails t ON t.project_id = p.value AND ${condition}`;
    const rows = all(
      `SELECT ${ROW} FROM ${tails}
       LEFT JOIN search_paths sp INDEXED BY exp_search_paths_project_path ON sp.project_id = t.project_id AND sp.path = t.head || t.tail
         AND sp.doc_type IN (SELECT value FROM json_each(?))${dated}
       LIMIT ?`,
      [projectsJson, ...parameters, typesJson, ...dates, room + 1],
    );
    const over = rows.length > room;
    let kept = rows;
    if (over) {
      work.truncated = settings.mutant !== "silent-limit";
      kept = settings.mutant === "limit-any-order" ? rows.slice(0, room) : newestOf(tails, parameters, room);
    }
    work.entries += kept.length;
    work.classes[name] = kept.length;
    for (const row of kept) if (row.row !== null) found.set(row.row, row);
    if (over) break;
  }
  return { rows: [...found.values()].sort((left, right) => left.row - right.row), work };

  /**
   * The newest rows of a class that does not fit: a k-way merge over its paths, one stream per path and type, each in
   * index order. Reads at most `room` rows: every stream's newest, then the rows after the newest ones taken.
   */
  function newestOf(tails, parameters, room) {
    const paths = all(`SELECT t.project_id, t.head || t.tail AS path FROM ${tails} LIMIT ?`, [
      projectsJson,
      ...parameters,
      room,
    ]);
    const newest = (older) => `SELECT ${ROW} FROM search_paths sp INDEXED BY exp_search_paths_project_path
      WHERE sp.project_id = ? AND sp.path = ? AND sp.doc_type = ? AND ${older}
      ORDER BY sp.doc_date DESC, sp.rowid DESC LIMIT 1`;
    // Two seeks, not `(doc_date, rowid) < (?, ?)`: SQLite seeks that by the date alone and re-reads the rows of one
    // date for each of them (20,001 rows of 500 dates: 5,704,580 steps).
    const first = newest(`1${dated}`);
    const sameDate = newest("sp.doc_date = ? AND sp.rowid < ?");
    const earlier = newest(`sp.doc_date < ?${from === undefined ? "" : " AND sp.doc_date >= ?"}`);
    const heap = new Heap();
    const kept = [];
    const take = (key, last) => {
      const row =
        last === undefined
          ? all(first, [...key, ...dates])[0]
          : (all(sameDate, [...key, last.doc_date, last.row])[0] ??
            all(earlier, [...key, last.doc_date, ...(from === undefined ? [] : [from])])[0]);
      if (row === undefined) return;
      kept.push(row);
      heap.push({ key, row });
    };
    const seen = new Set();
    for (const { project_id: projectId, path } of paths) {
      const key = JSON.stringify([projectId, path]);
      if (seen.has(key)) continue;
      seen.add(key);
      for (const type of types ?? ["session", "knowledge"]) {
        if (kept.length < room) take([projectId, path, type]);
      }
    }
    while (heap.items.length > 0 && kept.length < room) {
      const { key, row } = heap.pop();
      take(key, row);
    }
    return kept;
  }
}

const COUNT = "COUNT(*) AS count";

/** Rows the table cannot hold, in the scope that was read: their projects are answered as incomplete. */
export function unindexableRows(db, scope) {
  return selectUnindexable(db, scope, COUNT)[0].count;
}

/**
 * The alternative to answering them as incomplete (`settings.compareLeftOver`): the rows of the partial index that fit
 * the byte limit are compared like any other row, at most `limit` of them, and only the rest is incomplete.
 */
function leftOverRows(db, scope, limit) {
  const read = selectUnindexable(
    db,
    scope,
    `${ROW}, octet_length(sp.path) > ${MAX_BYTES} AS over`,
    `LIMIT ${Number(limit) + 1}`,
  );
  const rows = read.slice(0, limit).filter((row) => row.over === 0);
  return { rows, unread: read.length - rows.length };
}

function selectUnindexable(db, { projects, types, from, before }, columns, tail = "") {
  const statement = prepared(
    db,
    `SELECT ${columns} FROM json_each(?) p
     CROSS JOIN search_paths sp INDEXED BY exp_search_paths_unindexable ON sp.project_id = p.value
       AND sp.doc_type IN (SELECT value FROM json_each(?)) AND ${UNINDEXABLE("sp.path")}
     WHERE (? IS NULL OR sp.doc_date >= ?) AND (? IS NULL OR sp.doc_date < ?) ${tail}`,
  );
  return statement.all(
    JSON.stringify(projects),
    JSON.stringify(types ?? ["session", "knowledge"]),
    ...[from ?? null, from ?? null, before ?? null, before ?? null],
  );
}

const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
/** Equal scores and dates: by type, then id, where the product keeps the order it met the documents in. */
export const byRank = (left, right) =>
  right.score - left.score ||
  right.doc.date.localeCompare(left.doc.date) ||
  compareText(left.doc.type, right.doc.type) ||
  compareText(left.doc.id, right.doc.id);

export class TailsRepository extends SearchRepository {
  /** The work of the last path ranking. */
  pathWork = undefined;

  removeDocument(statements_, type, id) {
    return deletingPaths(this.db, "document", DOCUMENT_PATHS, [type, id], () =>
      super.removeDocument(statements_, type, id),
    );
  }

  removeDirtyDocuments(statements_) {
    return deletingPaths(this.db, "dirty", DIRTY_PATHS, [], () => super.removeDirtyDocuments(statements_));
  }

  insertDocument(statements_, type, id, document) {
    super.insertDocument(statements_, type, id, document);
    if (settings.mode !== "code" || !hasTails(this.db)) return;
    for (const path of new Set(document.paths.map((entry) => entry.path))) addPath(this.db, document.projectId, path);
  }

  rank(options) {
    const result = super.rank(options);
    result.ranked.sort(byRank);
    return result;
  }

  scorePaths(queriedPaths, accumulator, options) {
    const range = options.range ?? {};
    const scope = {
      projects: this.db
        .prepare(
          `SELECT id FROM projects WHERE status = 'tracked' ${options.projectId === undefined ? "" : "AND id = ?"}`,
        )
        .all(...(options.projectId === undefined ? [] : [options.projectId]))
        .map((row) => row.id),
      types: options.types?.length > 0 ? options.types : undefined,
      from: range.start,
      before: range.end,
    };
    const statuses = options.knowledgeStatuses ?? ["active"];
    const work = { entries: 0, truncated: false, unindexable: 0, paths: [] };
    const leftOver = settings.compareLeftOver
      ? leftOverRows(this.db, scope, settings.limit)
      : { rows: [], unread: unindexableRows(this.db, scope) };
    for (const queried of queriedPaths) {
      const read = readPath(this.db, queried, scope);
      work.entries += read.work.entries;
      work.truncated ||= read.work.truncated;
      work.paths.push(read.work);
      // By rowid, because the first of equally strong rows names the matched path.
      const rows =
        leftOver.rows.length === 0
          ? read.rows
          : [...read.rows, ...leftOver.rows].sort((left, right) => left.row - right.row);
      this.scorePath(this.withKnowledge(rows, statuses, options.kind), queried, accumulator);
    }
    if (settings.mutant !== "silent-unindexable") work.unindexable = leftOver.unread;
    this.pathWork = work;
    return work.unindexable + (work.truncated ? 1 : 0);
  }

  withKnowledge(rows, statuses, kind) {
    const ids = [...new Set(rows.filter((row) => row.doc_type === "knowledge").map((row) => row.doc_id))];
    if (ids.length === 0) return rows;
    const kept = new Set(
      this.db
        .prepare(
          `SELECT k.id FROM json_each(?) ids CROSS JOIN knowledge k ON k.id = ids.value
           WHERE k.status IN (SELECT value FROM json_each(?)) ${kind ? "AND k.kind = ?" : ""}`,
        )
        .all(JSON.stringify(ids), JSON.stringify(statuses), ...(kind ? [kind] : []))
        .map((row) => row.id),
    );
    return rows.filter((row) => row.doc_type !== "knowledge" || kept.has(row.doc_id));
  }

  scorePath(rows, queried, accumulator) {
    if (settings.mutant !== "first-class-wins") return super.scorePath(rows, queried, accumulator);
    const first = new Map();
    for (const row of rows) if (!first.has(row.doc_id)) first.set(row.doc_id, row);
    for (const row of first.values()) {
      const doc = accumulator(row.doc_type, row.doc_id, row.project_id, row.doc_date);
      doc.pathScore += pathMatchStrength(row.path, queried) * row.weight * PATH_WEIGHT;
      doc.matchedPaths.add(row.path);
    }
  }
}

/**
 * Builds the table for a database that has none, from what search_paths holds, and returns the rows written.
 * `runImmediateTransaction` is the product's.
 */
export function install(db, mode = settings.mode) {
  runImmediateTransaction(db, () => {
    db.exec(SCHEMA_SQL);
    const paths = db.prepare("SELECT DISTINCT project_id, path FROM search_paths").all();
    for (const row of paths) addPath(db, row.project_id, row.path);
    if (mode === "trigger") db.exec(TRIGGER_SQL);
  });
  return db.prepare("SELECT COUNT(*) AS count FROM exp_path_tails").get().count;
}

const WRITES = ["removeDocument", "removeDirtyDocuments", "insertDocument"];
const REBUILD_DELETE = "DELETE FROM search_paths";
const REDACTION_DELETE = "DELETE FROM search_paths WHERE doc_type = ? AND doc_id = ?";

/**
 * Puts the maintenance on the product's own prototype, so each `new SearchRepository(db)` in the product has it, and
 * wraps the two bare deletes no repository method covers, in place: the rebuild's and the redaction's. Returns the undo.
 */
export function attach() {
  const original = Object.fromEntries(WRITES.map((name) => [name, SearchRepository.prototype[name]]));
  // `super` in the subclass must keep meaning the product's code once the prototype carries the subclass's methods.
  const product = Object.create(null, Object.getOwnPropertyDescriptors(SearchRepository.prototype));
  Object.setPrototypeOf(TailsRepository.prototype, product);
  for (const name of WRITES) SearchRepository.prototype[name] = TailsRepository.prototype[name];
  const prepare = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function (sql, ...rest) {
    const statement = prepare.call(this, sql, ...rest);
    if (sql === REBUILD_DELETE && settings.mode === "code" && !settings.leaks.has("rebuild") && hasTails(this)) {
      const emptied = prepare.call(this, "DELETE FROM exp_path_tails");
      return { run: () => (emptied.run(), statement.run()) };
    }
    if (sql !== REDACTION_DELETE || !new Error().stack.includes("database-redaction")) return statement;
    return {
      run: (type, id) => deletingPaths(this, "redaction", DOCUMENT_PATHS, [type, id], () => statement.run(type, id)),
    };
  };
  return () => {
    Object.assign(SearchRepository.prototype, original);
    Object.setPrototypeOf(TailsRepository.prototype, SearchRepository.prototype);
    DatabaseSync.prototype.prepare = prepare;
  };
}

export { normalizePath, pathMatchStrength };
