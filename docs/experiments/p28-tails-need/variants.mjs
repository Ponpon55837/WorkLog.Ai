// 同一個召回，只換掉 SearchRepository.scorePaths。每個做法回傳列，計分沿用產品的 scorePath。
//   a      現行（產品程式，不動）
//   b      Session 那一半讀 session_paths，Knowledge 仍讀 search_paths
//   bIndex b 只用現有索引能表達的規則（相等、查詢以儲存路徑結尾）：用來指出索引表達不了什麼
//   c      段尾表 path_tails，三條規則都是它主鍵上的區段
//   e      不加表：search_paths 的索引改以 path 開頭，走過每條不同的路徑判三條規則，再讀符合的列
//   d      不加表：檔名規則走 idx_search_paths_basename，資料夾規則全部查詢共用一次掃描
import { Buffer } from "node:buffer";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { REPOSITORY, dist } from "./data.mjs";

const { pathKey } = await import(pathToFileURL(join(REPOSITORY, "packages", "core", "dist", "index.js")).href);
const { SearchRepository } = await dist("search-repository.js");
const { pathBasename } = await dist("search-text.js");
const { pathHash } = await dist("projector/session-paths.js");

export const product = SearchRepository.prototype.scorePaths;
export const TAIL_SEGMENTS = 64;
export const TAIL_BYTES = 4_096;

/** `a/b/c` → `a/b/c`、`b/c`、`c`；最多 64 個，由短到長保留。 */
export function tailsOf(path) {
  const tails = [];
  for (let at = path.length; at > 0 && tails.length < TAIL_SEGMENTS; ) {
    at = path.lastIndexOf("/", at - 1);
    const tail = path.slice(at + 1);
    if (Buffer.byteLength(tail) > TAIL_BYTES) break;
    if (tail) tails.push(tail);
    if (at <= 0) {
      if (at === 0) tails.push(path);
      break;
    }
  }
  return tails.reverse();
}

const WEIGHT = (count) => Math.min(1, 20 / Math.max(count, 1));

/** 查詢的範圍：專案（或全部追蹤中）、類型、日期。與產品的 scopeClause 同義。 */
function scopeOf(db, options) {
  const projects = options.projectId
    ? db.prepare("SELECT id FROM projects WHERE id = ? AND status = 'tracked'").all(options.projectId)
    : db.prepare("SELECT id FROM projects WHERE status = 'tracked'").all();
  const from = options.range?.start;
  const until = options.range?.end;
  const types = options.types?.length ? options.types : ["session", "knowledge"];
  return { projects: projects.map(({ id }) => id), from, until, types };
}

/** sp 的範圍條件，與 Knowledge 的狀態。 */
function where(scope) {
  return {
    sql: `sp.project_id IN (SELECT value FROM json_each(?)) AND sp.doc_type IN (SELECT value FROM json_each(?))
      ${scope.from ? "AND sp.doc_date >= ?" : ""} ${scope.until ? "AND sp.doc_date < ?" : ""}
      AND (sp.doc_type = 'session' OR (SELECT status FROM knowledge WHERE id = sp.doc_id) = 'active')`,
    values: [
      JSON.stringify(scope.projects),
      JSON.stringify(scope.types),
      ...(scope.from ? [scope.from] : []),
      ...(scope.until ? [scope.until] : []),
    ],
  };
}

const COLUMNS = "sp.doc_type, sp.doc_id, sp.project_id, sp.path, sp.weight, sp.doc_date";

/** 儲存路徑裡，哪些查詢是它的一段資料夾。每列 O(段數²) 次查表，與查詢條數無關；同一條路徑只算一次。 */
function folderMatcher(queries, mutant) {
  const wanted = new Set(queries);
  const longest = Math.max(0, ...queries.map((q) => q.length));
  const memo = new Map();
  return (path) => {
    let hits = memo.get(path);
    if (hits) return hits;
    hits = [];
    for (let from = 0; from >= 0 && from < path.length; ) {
      for (let to = path.indexOf("/", from + 1); to >= 0 && to - from <= longest; to = path.indexOf("/", to + 1)) {
        const run = path.slice(from, to);
        if (wanted.has(run)) hits.push(run);
      }
      if (mutant === "miss-inner-folder") break;
      const next = path.indexOf("/", from);
      from = next < 0 ? -1 : next + 1;
    }
    memo.set(path, hits);
    return hits;
  };
}

function groupByQuery(queries) {
  const rows = new Map(queries.map((q) => [q, new Map()]));
  return {
    add: (q, row) => rows.get(q).set(`${row.doc_type}\0${row.doc_id}\0${row.path}`, row),
    rows: (q) => [...rows.get(q).values()],
  };
}

function viaD(db, queries, scope, mutant) {
  const found = groupByQuery(queries);
  const byName = new Map();
  for (const q of queries) {
    const name = pathBasename(q);
    byName.set(name, [...(byName.get(name) ?? []), q]);
  }
  const { sql, values } = where(scope);
  const named = db.prepare(
    `SELECT ${COLUMNS} FROM json_each(?) j
     CROSS JOIN search_paths sp INDEXED BY idx_search_paths_basename ON sp.basename = j.value WHERE ${sql}`,
  );
  for (const row of named.iterate(JSON.stringify([...byName.keys()]), ...values)) {
    for (const q of byName.get(pathBasename(row.path))) found.add(q, row);
  }
  const folders = folderMatcher(queries, mutant);
  let refused = 0;
  db.function("wi_exp_folder", { deterministic: true }, (path, bytes) => {
    if (bytes <= TAIL_BYTES) return folders(path).length > 0 ? 1 : 0;
    refused += queries.filter((q) => pathBasename(q) !== pathBasename(path)).length;
    return 0;
  });
  const scan = db.prepare(
    `SELECT ${COLUMNS} FROM search_paths sp NOT INDEXED WHERE wi_exp_folder(sp.path, octet_length(sp.path)) AND ${sql}`,
  );
  for (const row of scan.iterate(...values)) for (const q of folders(row.path)) found.add(q, row);
  return { rows: found.rows, refused };
}

export const TAILS_SQL = `CREATE TABLE path_tails (
    tail TEXT NOT NULL, path TEXT NOT NULL, doc_type TEXT NOT NULL, doc_id TEXT NOT NULL,
    PRIMARY KEY (tail, path, doc_type, doc_id)
  ) WITHOUT ROWID`;

/** 段尾表：search_paths 的每一列、每個段尾一列。依主鍵順序寫，量到的是最緊的大小。 */
export function buildTails(db, mutant) {
  db.exec("DROP TABLE IF EXISTS path_tails");
  db.exec(TAILS_SQL);
  const memo = new Map();
  db.function("wi_exp_tails", { deterministic: true }, (path) => {
    let json = memo.get(path);
    if (json === undefined) {
      const tails = tailsOf(path);
      memo.set(path, (json = JSON.stringify(mutant === "miss-tail" ? tails.slice(0, -1) : tails)));
    }
    return json;
  });
  db.exec(`INSERT INTO path_tails SELECT j.value, sp.path, sp.doc_type, sp.doc_id
    FROM search_paths sp CROSS JOIN json_each(wi_exp_tails(sp.path)) j ORDER BY 1, 2, 3, 4`);
}

function viaC(db, queries, scope, mutant) {
  const found = groupByQuery(queries);
  const { sql, values } = where(mutant === "extra-late" ? { ...scope, until: undefined } : scope);
  const back = `CROSS JOIN search_paths sp NOT INDEXED
    ON sp.doc_type = t.doc_type AND sp.doc_id = t.doc_id AND sp.path = t.path WHERE ${sql}`;
  const ending = db.prepare(`SELECT ${COLUMNS} FROM path_tails t ${back} AND t.tail = ?`);
  const whole = db.prepare(`SELECT ${COLUMNS} FROM path_tails t ${back} AND t.tail = ? AND t.path = ?`);
  const under = db.prepare(`SELECT ${COLUMNS} FROM path_tails t ${back} AND t.tail >= ? AND t.tail < ?`);
  for (const q of queries) {
    for (const row of ending.iterate(...values, q)) found.add(q, row);
    for (const tail of tailsOf(q)) for (const row of whole.iterate(...values, tail, tail)) found.add(q, row);
    // "0" 是 "/" 的下一個字元。
    const low = mutant === "extra-prefix" ? q : `${q}/`;
    for (const row of under.iterate(...values, low, `${q}0`)) found.add(q, row);
  }
  return { rows: found.rows, refused: 0 };
}

function viaB(db, queries, scope, mutant, dictionary) {
  const found = groupByQuery(queries);
  if (scope.types.includes("knowledge")) {
    const rest = viaD2Knowledge(db, queries, { ...scope, types: ["knowledge"] });
    for (const q of queries) for (const row of rest.rows(q)) found.add(q, row);
  }
  if (!scope.types.includes("session")) return { rows: found.rows, refused: 0 };
  const role = mutant === "extra-rename" ? "" : "AND s.role = 'changed'";
  const rowsOf = db.prepare(
    `SELECT s.session_id, s.project_id, s.path_key, s.file_count, s.completed_at
     FROM session_paths s INDEXED BY idx_session_paths_key
     WHERE s.key_hash = ? AND s.project_id = ? AND s.path_key = ? ${role}
       AND s.completed_at >= ? AND s.completed_at < ?`,
  );
  const from = scope.from ? Date.parse(scope.from) : -8.64e15;
  const until = scope.until ? Date.parse(scope.until) : 8.64e15;
  const read = (projectId, key, wanted) => {
    for (const s of rowsOf.iterate(pathHash(projectId, key), projectId, key, from, until)) {
      const row = {
        doc_type: "session",
        doc_id: s.session_id,
        project_id: s.project_id,
        path: s.path_key,
        weight: WEIGHT(s.file_count),
        doc_date: new Date(s.completed_at).toISOString(),
      };
      for (const q of wanted) found.add(q, row);
    }
  };
  const keyed = queries.map((q) => [q, pathKey(q)]);
  if (!dictionary) {
    for (const projectId of scope.projects)
      for (const [q, key] of keyed) for (const tail of tailsOf(key)) read(projectId, tail, [q]);
    return { rows: found.rows, refused: 0 };
  }
  // 沒有一個索引以段尾或檔名開頭，所以要走過每個不同的鍵：對 key_hash 逐個跳到下一個（鬆散索引掃描）。
  const byName = new Map();
  const byKey = new Map();
  for (const [q, key] of keyed) {
    byName.set(pathBasename(key), [...(byName.get(pathBasename(key)) ?? []), [q, key]]);
    byKey.set(key, [...(byKey.get(key) ?? []), q]);
  }
  const folders = folderMatcher([...byKey.keys()], mutant);
  const projects = new Set(scope.projects);
  const keys = db.prepare(
    `WITH RECURSIVE k(h) AS (
       SELECT MIN(key_hash) FROM session_paths
       UNION ALL
       SELECT (SELECT MIN(n.key_hash) FROM session_paths n INDEXED BY idx_session_paths_key WHERE n.key_hash > k.h)
       FROM k WHERE k.h IS NOT NULL)
     SELECT s.project_id, s.path_key FROM k CROSS JOIN session_paths s ON s.rowid =
       (SELECT f.rowid FROM session_paths f INDEXED BY idx_session_paths_key WHERE f.key_hash = k.h LIMIT 1)`,
  );
  for (const { project_id: projectId, path_key: key } of keys.all()) {
    if (!projects.has(projectId)) continue;
    const wanted = new Set(folders(key).flatMap((folder) => byKey.get(folder)));
    for (const [q, own] of byName.get(pathBasename(key)) ?? [])
      if (key === own || key.endsWith(`/${own}`) || own.endsWith(`/${key}`)) wanted.add(q);
    if (wanted.size > 0) read(projectId, key, wanted);
  }
  return { rows: found.rows, refused: 0 };
}

/** Knowledge 那一半：由主鍵的類型前綴讀，一次。 */
function viaD2Knowledge(db, queries, scope) {
  const found = groupByQuery(queries);
  const folders = folderMatcher(queries);
  const names = new Map();
  for (const q of queries) names.set(pathBasename(q), [...(names.get(pathBasename(q)) ?? []), q]);
  const { sql, values } = where(scope);
  const rows = db.prepare(
    `SELECT ${COLUMNS} FROM search_paths sp NOT INDEXED WHERE sp.doc_type = 'knowledge' AND ${sql}`,
  );
  for (const row of rows.iterate(...values)) {
    for (const q of names.get(pathBasename(row.path)) ?? []) found.add(q, row);
    for (const q of folders(row.path)) found.add(q, row);
  }
  return found;
}

export const PATH_INDEX = "idx_exp_search_paths_path";
export const buildPathIndex = (db) =>
  db.exec(`CREATE INDEX IF NOT EXISTS ${PATH_INDEX} ON search_paths(path, doc_type)`);

function viaE(db, queries, scope, mutant) {
  const found = groupByQuery(queries);
  const byName = new Map();
  for (const q of queries) byName.set(pathBasename(q), [...(byName.get(pathBasename(q)) ?? []), q]);
  const folders = folderMatcher(queries, mutant);
  const { sql, values } = where(scope);
  const rowsOf = db.prepare(
    `SELECT ${COLUMNS} FROM search_paths sp INDEXED BY ${PATH_INDEX} WHERE sp.path = ? AND ${sql}`,
  );
  const paths = db.prepare(
    `WITH RECURSIVE k(p) AS (
       SELECT MIN(path) FROM search_paths INDEXED BY ${PATH_INDEX}
       UNION ALL
       SELECT (SELECT MIN(n.path) FROM search_paths n INDEXED BY ${PATH_INDEX} WHERE n.path > k.p)
       FROM k WHERE k.p IS NOT NULL)
     SELECT p FROM k WHERE p IS NOT NULL`,
  );
  for (const { p: path } of paths.all()) {
    const wanted = new Set(folders(path));
    for (const q of byName.get(pathBasename(path)) ?? [])
      if (path === q || path.endsWith(`/${q}`) || q.endsWith(`/${path}`)) wanted.add(q);
    if (wanted.size > 0) for (const row of rowsOf.iterate(path, ...values)) for (const q of wanted) found.add(q, row);
  }
  return { rows: found.rows, refused: 0 };
}

const WAYS = {
  e: viaE,
  b: (db, queries, scope, mutant) => viaB(db, queries, scope, mutant, true),
  bIndex: (db, queries, scope, mutant) => viaB(db, queries, scope, mutant, false),
  c: viaC,
  d: viaD,
};

/** 把 `store` 的召回換成 `way`；"a" 是產品原樣。`spent` 收路徑比對那一段的毫秒。 */
export function useWay(way, { mutant, spent } = {}) {
  SearchRepository.prototype.scorePaths = function scorePaths(queries, accumulator, options) {
    const started = performance.now();
    try {
      if (way === "a") return product.call(this, queries, accumulator, options);
      const { rows, refused } = WAYS[way](this.db, queries, scopeOf(this.db, options), mutant);
      for (const q of queries) this.scorePath(rows(q), q, accumulator);
      return refused;
    } finally {
      if (spent) spent.ms += performance.now() - started;
    }
  };
}
