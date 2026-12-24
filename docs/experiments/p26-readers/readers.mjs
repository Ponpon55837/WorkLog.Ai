/*
 * Prototype of the readers of `session_paths` (#659 P2-6 a, b, c). Not product code. "GUESS Gn" marks what the spec
 * leaves open (README, 猜法). `fault` turns on one wrong version; `as-written:*` is the spec's own text where this
 * prototype departs from it because of a counterexample (README, 發現).
 */
import { parseInstant } from "../../../packages/core/dist/instant.js";
import { compareSqlText } from "../../../packages/storage/dist/sql-text-order.js";
import { keyBoundsSql, keysetScope, readKeysetCursor, resumeCursor } from "../../../packages/storage/dist/query/keyset.js";
import { runReadTransaction } from "../../../packages/storage/dist/sqlite-transaction.js";
import { h48, parseChanges, pathExact, pathKey } from "./projection.mjs";
import { CATCH_UP, catchUpForRead, COMPLETE, projectionReadState } from "./read-gate.mjs";

const NARROW = "key_head = 1 AND role = 'changed' AND file_count <= 20";
const KEY_COLUMNS = [
  { sql: "completed_at", direction: "desc", kind: "integer" },
  { sql: "session_walk_seq", direction: "desc", kind: "integer" },
];
const ORDER = "ORDER BY completed_at DESC, session_walk_seq DESC";
const ATTENTION = ["failed", "not_run"];
const SPELLINGS = 5;
const PREVIEW = 5;
const HINT_BYTES = 262_144;
export const P_MAX = 20_000;
/** GUESS G4: "the existing work budget" of the Session-driven listing has no number; Sessions examined a page. */
export const DRIVE_SESSIONS = 2_000;

const iso = (ms) => new Date(ms).toISOString();
/** A list whose cursor holds the instant as text and the walk number, whatever the table stores. */
const listSpec = (name, version) => ({
  name,
  version,
  class: "display",
  columns: [
    { sql: "completed_at", direction: "desc", kind: "timestamp", read: (row) => iso(row.completed_at) },
    { sql: "session_walk_seq", direction: "desc", kind: "integer", read: (row) => row.session_walk_seq },
  ],
  defaultLimit: 20,
  maxLimit: 100,
});
export const HISTORY = listSpec("fileHistory.sessions", 2);
export const MEMBERS = listSpec("hotspots.members", 1);

/** The directory of a path: before the last "/", or "." when there is none. A file of the root "/" has "". */
const DIRECTORY = (column) => `CASE WHEN instr(${column}, '/') > 0
  THEN rtrim(rtrim(${column}, replace(${column}, '/', '')), '/') ELSE '.' END`;
export const directoryOf = (path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".");

const slashes = (text) => text.replace(/\\/g, "/");
/** GUESS G5: roots and names compare without letter case, as `normalizePath` today; the input is not trimmed. */
function relative(raw, contexts) {
  const value = slashes(raw);
  for (const { rootPath } of contexts) {
    const root = slashes(rootPath).replace(/\/+$/, "");
    if (root && value.toLowerCase().startsWith(`${root.toLowerCase()}/`)) return value.slice(root.length + 1);
  }
  return value;
}
const withoutLine = (path) => path.replace(/#[Ll]\d.*$/s, "").replace(/:\d+(?::\d+)?$/, "");
function withoutName(path, contexts) {
  const name = contexts.find((each) => each.name && path.toLowerCase().startsWith(`${each.name.toLowerCase()}/`))?.name;
  return name === undefined ? path : path.slice(name.length + 1);
}

/** The keys (or, in `exact`, the one spelling) an input may mean, in the order they are tried. */
export function candidatesOf(raw, mode, contexts, fault) {
  const literal = relative(raw, contexts);
  if (mode === "exact" && fault !== "exact-falls-back") return [pathExact(literal)].filter((each) => each !== undefined);
  const line = withoutLine(literal);
  // GUESS G6: "then" is read as cumulative: literal, without the line, without the line and the name.
  // "literal-only" is no wrong version: the material's truth knows no candidates (run-fixtures.mjs).
  const forms = fault === "literal-only" ? [literal] : fault === "always-strip" ? [withoutName(line, contexts)] : [literal, line, withoutName(line, contexts)];
  const paths = forms.map(pathExact).filter((each) => each !== undefined);
  return [...new Set(mode === "exact" ? paths : paths.map((each) => pathKey(each)))];
}

class Heap {
  items = [];
  constructor(before) {
    this.before = before;
  }
  push(item) {
    let at = this.items.push(item) - 1;
    for (let up; at > 0 && this.before(item, this.items[(up = (at - 1) >> 1)]); at = up) this.items[at] = this.items[up];
    this.items[at] = item;
  }
  pop() {
    const { items } = this;
    const top = items[0];
    const last = items.pop();
    if (items.length === 0) return top;
    let at = 0;
    for (let child = 1; child < items.length; child = at * 2 + 1) {
      if (child + 1 < items.length && this.before(items[child + 1], items[child])) child += 1;
      if (!this.before(items[child], last)) break;
      items[at] = items[child];
      at = child;
    }
    items[at] = last;
    return top;
  }
}

export function createReaders(db, { projection, hash = h48, catchUp = {}, fault, pMax = P_MAX, driveSessions = DRIVE_SESSIONS }) {
  const REQUIRED = [projection];
  const scope = keysetScope(db);
  const statements = new Map();
  const sql = (text) => {
    if (!statements.has(text)) statements.set(text, db.prepare(text));
    return statements.get(text);
  };
  const readers = { lastCatchUp: undefined };

  /** Every reader: catch up once outside a transaction, then the state and all reads in one snapshot. */
  function read(projectIds, act) {
    // Statements live for one read, so a caller that counts `prepare` counts what a read runs.
    statements.clear();
    if (catchUp !== false) readers.lastCatchUp = catchUpForRead(db, REQUIRED, { ...CATCH_UP, ...catchUp, fault });
    return runReadTransaction(db, () => {
      const ids = projectIds ?? sql("SELECT id FROM projects WHERE status = 'tracked' ORDER BY id").all().map((row) => row.id);
      return act(projectionReadState(db, REQUIRED, ids, fault), ids);
    });
  }

  /**
   * The Sessions of the rows a page shows, from the facts. GUESS G7: a row whose Session is gone, voided or elsewhere is
   * left out of what is listed and still moves the cursor: the cursor follows the last row read, not the last one shown.
   */
  function factsOf(projectId, rows) {
    const found = sql(
      `SELECT s.id, s.title, s.completed_at FROM json_each(?) ids
       CROSS JOIN sessions s INDEXED BY sqlite_autoindex_sessions_1 ON s.id = ids.value
       WHERE ${fault === "no-fact-check" ? "? IS NOT NULL" : "s.voided_at IS NULL AND s.project_id = ?"}`,
    ).all(JSON.stringify(rows.map((row) => row.session_id)), projectId);
    return new Map(found.map((row) => [row.id, row]));
  }

  /** GUESS G8: one completeness holds both the state and the next cursor; the state's reason wins. */
  function pageState(state, spec, last, more, from, query) {
    const nextCursor = more ? resumeCursor(spec, last, from, query, scope) : undefined;
    if (state.completeness.state !== "complete") return nextCursor ? { ...state.completeness, nextCursor } : state.completeness;
    return nextCursor ? { state: "partial", reason: "page_limit", nextCursor } : COMPLETE;
  }

  const bounds = (after, range) => {
    if (fault === "time-only-cursor" && after) return { sql: "AND completed_at < ?", parameters: [after[0]] };
    if (fault === "inclusive-cursor" && after)
      return { sql: "AND (completed_at, session_walk_seq) <= (?, ?)", parameters: [...after] };
    return keyBoundsSql(KEY_COLUMNS, range, after);
  };
  const position = (values) => values && [Date.parse(values[0]), values[1]];

  // ---- 6a ----

  /** Where a list's rows are: one path of one project, by key or by spelling. */
  const pathOf = (projectId, mode, path) =>
    mode === "exact"
      ? { index: "idx_session_paths_exact", where: "exact_hash = ? AND project_id = ? AND path_exact = ?", values: [hash(projectId, path), projectId, path] }
      : {
          index: "idx_session_paths_key",
          where: `key_hash = ? ${fault === "head-not-asked" ? "" : "AND key_head = 1"} AND project_id = ? AND path_key = ?`,
          values: [hash(projectId, path), projectId, path],
        };
  const VALUES = "session_id, completed_at, session_walk_seq, verification_status, file_count";
  const rowsAfter = (at, after, limit, extra = "") => {
    const bound = bounds(after);
    return sql(
      `SELECT ${VALUES} FROM session_paths INDEXED BY ${at.index} WHERE ${at.where} ${extra} ${bound.sql} ${ORDER} LIMIT ?`,
    ).all(...at.values, ...bound.parameters, limit);
  };
  const resolve = (projectId, mode, candidates) =>
    candidates.find((path) => {
      const at = pathOf(projectId, mode, path);
      return sql(`SELECT 1 FROM session_paths INDEXED BY ${at.index} WHERE ${at.where} LIMIT 1`).get(...at.values);
    }) ?? candidates[0];

  const pendingOf = (projectId, ids) =>
    new Map(
      sql(
        `SELECT ids.value AS id, COUNT(*) AS n FROM json_each(?) ids
         CROSS JOIN outstanding_items i INDEXED BY idx_outstanding_items_project_status
           ON i.project_id = ? AND i.status = 'pending' AND i.source_session_id = ids.value GROUP BY ids.rowid`,
      ).all(JSON.stringify(ids), projectId).map((row) => [row.id, row.n]),
    );

  /**
   * The rename hint of the listed Sessions (#572). GUESS G9: `derive`'s parser gives pairs; what makes a hint uncertain
   * and that a case-only rename is none in `key` mode are the material's rules, which `derive` does not hold.
   */
  function hintsOf(ids, mode, wanted) {
    const same = mode === "exact" ? (path) => path : (path) => pathKey(path);
    const rows = sql(
      `SELECT s.id, octet_length(s.changed_file_changes_json) > ${HINT_BYTES} AS over,
         CASE WHEN octet_length(s.changed_file_changes_json) BETWEEN 3 AND ${HINT_BYTES} THEN s.changed_file_changes_json END AS text
       FROM json_each(?) ids CROSS JOIN sessions s INDEXED BY sqlite_autoindex_sessions_1 ON s.id = ids.value`,
    ).all(JSON.stringify(ids));
    const hints = new Map();
    for (const { id, over, text } of rows) {
      if (over) hints.set(id, { omitted: true });
      if (text === null) continue;
      const pairs = parseChanges(text).filter(({ from, to, renamed }) => renamed && (fault === "case-only-hint" || same(from) !== same(to)));
      const into = pairs.filter(({ to }) => same(to) === wanted);
      if (into.length === 0) continue;
      const previousPaths = [...new Set(into.map(({ from }) => from))].sort(compareSqlText);
      const chained = into.some((edge) => pairs.some((other) => same(other.to) === same(edge.from) || same(other.from) === same(edge.to)));
      hints.set(id, { previousPaths, uncertain: previousPaths.length > 1 || chained });
    }
    return hints;
  }

  /** Any number of paths, or one path after a cursor. */
  readers.fileHistory = ({ project, contexts = [project], paths, match = "key", cursor, limit = 5 }) =>
    read([project.id], (state) => {
      const { id: projectId } = project;
      const filterOf = (path) =>
        fault === "cursor-without-mode" ? { projectId, path } : { projectId, mode: match, path };
      const wanted = paths.map((raw) => ({ raw, candidates: candidatesOf(raw, match, contexts, fault) }));
      if (cursor !== undefined) {
        const [{ raw, candidates }] = wanted;
        // The path is the one the cursor was made for. As written it is chosen again from the rows of this moment.
        const own = candidates.map((path) => ({ path, values: readKeysetCursor(HISTORY, cursor, { filter: filterOf(path) }, scope) }));
        const again =
          fault === "as-written:candidates-on-each-page" && state.readable
            ? own.find(({ path }) => path === resolve(projectId, match, candidates))
            : own.find(({ values }) => !("outcome" in values)) ?? own[0];
        if (!again || "outcome" in again.values) return { outcome: "invalid_cursor", reason: again?.values.reason ?? "other_query" };
        // GUESS G10: a cursor is judged before the state, so a wrong one is not told to come back later.
        if (!state.readable) return { outcome: "file_history_page", path: raw, items: [], completeness: { ...state.completeness, nextCursor: cursor } };
        const at = pathOf(projectId, match, again.path);
        const after = position(again.values);
        const rows = rowsAfter(at, after, limit + 1);
        const shown = rows.slice(0, limit);
        const totals = fault === "totals-on-every-page" ? totalsOf(projectId, at) : undefined;
        return {
          outcome: "file_history_page",
          path: raw,
          resolved: again.path,
          items: digests(projectId, match, again.path, shown),
          ...(totals ? { totals } : {}),
          completeness: pageState(state, HISTORY, shown.at(-1), rows.length > limit, again.values, { filter: filterOf(again.path) }),
        };
      }
      if (!state.readable) return { outcome: "file_history", files: [], completeness: state.completeness };
      const files = new Map();
      for (const { raw, candidates } of wanted) {
        // GUESS G11: two inputs that end at one path are answered once, after the candidates are resolved.
        const path = candidates.length ? resolve(projectId, match, candidates) : undefined;
        if (!files.has(path)) files.set(path, first(projectId, match, path, raw, limit, state, filterOf));
      }
      // GUESS G12: the state is told on each file's list and on the whole answer.
      return { outcome: "file_history", files: [...files.values()], completeness: state.completeness };
    });

  function digests(projectId, mode, path, rows) {
    const facts = factsOf(projectId, rows);
    const listed = rows.filter((row) => facts.has(row.session_id));
    const ids = listed.map((row) => row.session_id);
    const pending = pendingOf(projectId, ids);
    const hints = hintsOf(ids, mode, path);
    return listed.map((row) => ({
      id: row.session_id,
      completedAt: iso(row.completed_at),
      title: facts.get(row.session_id).title,
      status: row.verification_status,
      pending: pending.get(row.session_id) ?? 0,
      ...(hints.has(row.session_id) ? { hint: hints.get(row.session_id) } : {}),
    }));
  }

  function totalsOf(projectId, at) {
    const groups = sql(
      `SELECT sp.verification_status AS status, COUNT(*) AS sessions, SUM(sp.file_count > 20) AS broad,
         MIN(sp.completed_at) AS first, MAX(sp.completed_at) AS last,
         SUM((SELECT CASE WHEN json_valid(s.work_summary_json)
             THEN COALESCE(json_array_length(s.work_summary_json, '$.decisions'), 0) > 0 ELSE 0 END
           FROM sessions s INDEXED BY sqlite_autoindex_sessions_1 WHERE s.id = sp.session_id)) AS decisions,
         SUM((SELECT COUNT(*) FROM outstanding_items i INDEXED BY idx_outstanding_items_project_status
           WHERE i.project_id = sp.project_id AND i.status = 'pending' AND i.source_session_id = sp.session_id)) AS pending
       FROM session_paths sp INDEXED BY ${at.index} WHERE ${at.where} GROUP BY sp.verification_status`,
    ).all(...at.values);
    const sum = (name) => groups.reduce((total, row) => total + (row[name] ?? 0), 0);
    return {
      sessions: sum("sessions"),
      ...(groups.length
        ? { firstAt: iso(Math.min(...groups.map((row) => row.first))), lastAt: iso(Math.max(...groups.map((row) => row.last))) }
        : {}),
      verification: Object.fromEntries(groups.map((row) => [row.status, row.sessions])),
      withDecisions: sum("decisions"),
      pendingItems: sum("pending"),
      broadChanges: sum("broad"),
    };
  }

  function first(projectId, mode, path, raw, limit, state, filterOf) {
    const none = { sessions: 0, verification: {}, withDecisions: 0, pendingItems: 0, broadChanges: 0 };
    // GUESS G13: an input that is no path (empty, the root itself) is a path nobody changed.
    if (path === undefined)
      return { path: raw, totals: none, recent: { items: [], completeness: state.completeness }, attention: [], omitted: { older: 0, attention: 0 } };
    const at = pathOf(projectId, mode, path);
    const rows = rowsAfter(at, undefined, limit + 1);
    const recent = rows.slice(0, limit);
    const totals = totalsOf(projectId, at);
    const candidates =
      ATTENTION.reduce((n, status) => n + (totals.verification[status] ?? 0), 0) -
      recent.filter((row) => ATTENTION.includes(row.verification_status)).length;
    const last = recent.at(-1);
    const after = last && [last.completed_at, fault === "attention-after-the-instant" ? 0 : last.session_walk_seq];
    const attention = candidates > 0 ? rowsAfter(at, after, 3, "AND verification_status IN ('failed', 'not_run')") : [];
    // GUESS G14: LIMIT 6 is five shown and one that tells there are more.
    const spelled =
      mode === "exact" ? []
        : sql(
            `SELECT path_exact AS path, COUNT(*) AS sessions FROM session_paths INDEXED BY idx_session_paths_key
             WHERE key_hash = ? AND project_id = ? AND path_key = ? GROUP BY path_exact ORDER BY COUNT(*) DESC, path_exact LIMIT ${SPELLINGS + 1}`,
          ).all(...at.values).map((row) => ({ ...row }));
    return {
      path: raw,
      // GUESS G18: the path that was answered is told; the spec's answer only repeats the input.
      resolved: path,
      totals,
      recent: {
        items: digests(projectId, mode, path, recent),
        completeness: pageState(state, HISTORY, last, rows.length > limit, undefined, { filter: filterOf(path) }),
      },
      attention: digests(projectId, mode, path, attention),
      omitted: { older: totals.sessions - recent.length, attention: candidates - attention.length },
      ...(spelled.length > 1 ? { spellings: spelled.slice(0, SPELLINGS) } : {}),
      ...(spelled.length > SPELLINGS ? { moreSpellings: true } : {}),
    };
  }

  // ---- 6b ----

  const RANK = "session_count DESC, failed_count DESC, last_changed_at DESC, path_key ASC";
  const byRank = (a, b) =>
    b.session_count - a.session_count || b.failed_count - a.failed_count || b.last_changed_at - a.last_changed_at ||
    (fault === "tie-by-utf16" ? (a.path_key < b.path_key ? -1 : Number(a.path_key > b.path_key)) : compareSqlText(a.path_key, b.path_key)) ||
    (fault === "tie-by-project-reversed" ? -1 : 1) * compareSqlText(a.project_id, b.project_id);

  function newestOf(projectId, key, { after, range, limit }) {
    const bound = bounds(after, range);
    return sql(
      `SELECT session_id, completed_at, session_walk_seq, verification_status, path_exact
       FROM session_paths INDEXED BY idx_session_paths_narrow
       WHERE key_hash = ? AND ${NARROW} AND project_id = ? AND path_key = ? ${bound.sql}
       ORDER BY completed_at DESC, ${fault === "preview-by-session-id" ? "session_id" : "session_walk_seq DESC"} LIMIT ?`,
    ).all(hash(projectId, key), projectId, key, ...bound.parameters, limit);
  }

  function hotspotOf(row, preview, groupBy) {
    const facts = factsOf(row.project_id, preview);
    const shown = preview.filter((each) => facts.has(each.session_id));
    // GUESS G15: the spelling is that of the first row read; with no row left (behind) it is the key.
    const spelling = preview[0]?.path_exact;
    return {
      projectId: row.project_id,
      key: row.path_key,
      path: spelling === undefined ? row.path_key : groupBy === "directory" ? directoryOf(spelling) : spelling,
      sessionCount: row.session_count,
      failedCount: row.failed_count,
      notRunCount: row.not_run_count,
      lastChangedAt: iso(row.last_changed_at),
      recentSessions: shown.map((each) => ({
        id: each.session_id, title: facts.get(each.session_id).title, completedAt: iso(each.completed_at), status: each.verification_status,
      })),
    };
  }

  readers.hotspots = ({ projectId, range, groupBy = "file", limit = 20 } = {}) =>
    read(projectId === undefined ? undefined : [projectId], (state, ids) => {
      if (!state.readable) return { outcome: "hotspots", items: [], completeness: state.completeness };
      const open = range?.from === undefined && range?.before === undefined;
      if (open && (groupBy === "file" || fault === "directories-by-adding-stats")) {
        const key = groupBy === "file" ? "path_key" : DIRECTORY("path_key");
        const ranked = ids
          .flatMap((id) =>
            sql(
              groupBy === "file"
                ? `SELECT * FROM path_stats WHERE project_id = ? ORDER BY ${RANK} LIMIT ?`
                : `SELECT project_id, ${key} AS path_key, SUM(session_count) AS session_count, SUM(failed_count) AS failed_count,
                     SUM(not_run_count) AS not_run_count, MAX(last_changed_at) AS last_changed_at
                   FROM path_stats WHERE project_id = ? GROUP BY 2 ORDER BY 3 DESC, 4 DESC, 6 DESC, 2 LIMIT ?`,
            ).all(id, limit),
          )
          .sort(byRank)
          .slice(0, limit);
        const items = ranked.map((row) => hotspotOf(row, newestOf(row.project_id, row.path_key, { limit: PREVIEW }), groupBy));
        return { outcome: "hotspots", items, completeness: state.completeness };
      }
      return { outcome: "hotspots", items: inPeriod(ids, range, groupBy, limit), completeness: state.completeness };
    });

  /** 6c: the Sessions of the period lead, each through its own rows. */
  function inPeriod(ids, range = {}, groupBy, limit) {
    const directory = groupBy === "directory";
    const narrow = fault === "broad-in-period" ? "sp.key_head = 1 AND sp.role = 'changed'" : "sp.key_head = 1 AND sp.role = 'changed' AND sp.file_count <= 20";
    const period = [
      ...(range.from === undefined ? [] : [["s.completed_at >= ?", iso(range.from)]]),
      ...(range.before === undefined ? [] : [["s.completed_at < ?", iso(range.before)]]),
    ];
    const source = `SELECT ${directory && fault !== "directory-without-distinct" ? "DISTINCT" : ""} sp.project_id, ${directory ? DIRECTORY("sp.path_key") : "sp.path_key"} AS path_key,
           sp.session_id, sp.completed_at, sp.session_walk_seq, sp.verification_status
         FROM json_each(?) p
         CROSS JOIN sessions s INDEXED BY idx_sessions_project_voided_completed ON s.project_id = p.value AND s.voided_at IS NULL
           ${period.map(([clause]) => `AND ${clause}`).join(" ")}
         CROSS JOIN session_paths sp INDEXED BY sqlite_autoindex_session_paths_1 ON sp.session_id = s.id
         WHERE ${narrow}`;
    const top = `SELECT project_id, path_key, COUNT(*) AS session_count, SUM(verification_status = 'failed') AS failed_count,
           SUM(verification_status = 'not_run') AS not_run_count, MAX(completed_at) AS last_changed_at
         FROM touched GROUP BY project_id, path_key ORDER BY ${RANK}, project_id LIMIT ?`;
    const values = [JSON.stringify(ids), ...period.map(([, value]) => value), limit];
    // A file's newest Sessions have an index of their own; ranking every row of the period for them doubles the cost.
    if (!directory)
      return sql(`WITH touched AS NOT MATERIALIZED (${source}) ${top}`).all(...values)
        .map((row) => hotspotOf(row, newestOf(row.project_id, row.path_key, { range, limit: PREVIEW }), groupBy));
    const rows = sql(
      `WITH touched AS (${source}),
       top AS (${top}),
       recent AS (
         SELECT t.*, ROW_NUMBER() OVER (PARTITION BY project_id, path_key ORDER BY completed_at DESC, session_walk_seq DESC) AS place
         FROM touched t WHERE (project_id, path_key) IN (SELECT project_id, path_key FROM top)),
       latest AS (SELECT * FROM recent WHERE place <= ${PREVIEW})
       SELECT top.*, latest.session_id, latest.completed_at, latest.session_walk_seq, latest.verification_status
       FROM latest CROSS JOIN top ON +top.path_key = latest.path_key AND +top.project_id = latest.project_id
       ORDER BY top.session_count DESC, top.failed_count DESC, top.last_changed_at DESC, top.path_key, top.project_id, latest.place`,
    ).all(...values);
    const groups = new Map();
    for (const row of rows) {
      const at = JSON.stringify([row.project_id, row.path_key]);
      if (!groups.has(at)) groups.set(at, []);
      groups.get(at).push(row);
    }
    return [...groups.values()].map((preview) => {
      // GUESS G16: a directory may be spelled in more than one way by its newest Session; the first path in byte order.
      const [{ session_id, path_key }] = preview;
      preview[0].path_exact = sql(
        `SELECT path_exact FROM session_paths WHERE session_id = ? AND ${NARROW} AND ${DIRECTORY("path_key")} = ? ORDER BY path_exact LIMIT 1`,
      ).get(session_id, path_key)?.path_exact;
      return hotspotOf(preview[0], preview, groupBy);
    });
  }

  /** Hints of a context: what a path saw in 30 days. GUESS G17: inputs go through the same candidates as 6a. */
  readers.hints = ({ project, contexts = [project], paths, since }) =>
    read([project.id], (state) => {
      if (!state.readable) return { items: [], completeness: state.completeness };
      const items = new Map();
      for (const raw of paths) {
        const candidates = candidatesOf(raw, "key", contexts, fault);
        if (candidates.length === 0) continue;
        const key = resolve(project.id, "key", candidates);
        if (items.has(key)) continue;
        const values = [hash(project.id, key), project.id, key];
        const recent = sql(
          `SELECT COUNT(*) AS n, COALESCE(SUM(verification_status = 'failed'), 0) AS failed, COALESCE(SUM(verification_status = 'not_run'), 0) AS notRun
           FROM session_paths INDEXED BY idx_session_paths_narrow WHERE key_hash = ? AND ${NARROW} AND project_id = ? AND path_key = ? AND completed_at >= ?`,
        ).get(...values, since);
        const { n: total } = sql(
          `SELECT COUNT(*) AS n FROM session_paths INDEXED BY idx_session_paths_key
           WHERE key_hash = ? AND key_head = 1 AND role = 'changed' AND project_id = ? AND path_key = ?`,
        ).get(...values);
        if (total > 0) items.set(key, { path: raw, sessionCount: recent.n, failedCount: recent.failed, notRunCount: recent.notRun, totalSessions: total });
      }
      return { items: [...items.values()], completeness: state.completeness };
    });

  // ---- members ----

  /** The files directly in a directory, at most `pMax + 1` of them; jumps over each subdirectory. */
  function directFiles(projectId, directory) {
    const prefix = directory === "." ? "" : `${directory}/`;
    const to = prefix === "" ? "\u{10ffff}\u{10ffff}" : `${prefix.slice(0, -1)}0`;
    const after = sql("SELECT path_key FROM path_stats WHERE project_id = ? AND path_key >= ? AND path_key < ? ORDER BY path_key");
    const found = [];
    // As written only files count towards pMax; here each subdirectory does too, or they cost without a bound.
    let seen = 0;
    let from = prefix;
    while (from !== undefined && found.length <= pMax) {
      const rows = after.iterate(projectId, from, to);
      from = undefined;
      for (const { path_key: path } of rows) {
        if ((seen += 1) > pMax + 1 && fault !== "as-written:subdirectories-uncounted") return { found, over: true };
        const slash = path.indexOf("/", prefix.length);
        if (slash >= 0 && fault !== "subtree-as-members") {
          from = `${path.slice(0, slash)}0`;
          break;
        }
        if (found.push(path) > pMax) break;
      }
    }
    return { found, over: found.length > pMax };
  }

  function merged(projectId, files, after, range, limit) {
    const bound = bounds(after, range);
    const seek = (tail) =>
      sql(`SELECT session_id, completed_at, session_walk_seq, verification_status FROM session_paths INDEXED BY idx_session_paths_narrow
        WHERE key_hash = ? AND ${NARROW} AND project_id = ? AND path_key = ? ${tail} ${ORDER} LIMIT 1`);
    const heap = new Heap((a, b) => a.completed_at > b.completed_at || (a.completed_at === b.completed_at && a.session_walk_seq > b.session_walk_seq));
    const load = (file, from) => {
      const at = from ? bounds(from, range) : bound;
      const row = seek(at.sql).get(file.hash, projectId, file.key, ...at.parameters);
      if (row && from && row.completed_at === from[0] && row.session_walk_seq === from[1]) throw new Error("The stream does not advance.");
      if (row) heap.push({ ...row, file });
    };
    for (const key of files) load({ key, hash: hash(projectId, key) });
    const rows = [];
    while (heap.items.length > 0) {
      const head = heap.pop();
      const repeated = rows.at(-1)?.session_id === head.session_id && fault !== "merge-keeps-repeats";
      if (!repeated) {
        if (rows.length === limit) return { rows, more: true };
        rows.push(head);
      }
      load(head.file, [head.completed_at, head.session_walk_seq]);
    }
    return { rows, more: false };
  }

  /** The Sessions lead, newest first, each asked for a row in the directory; at most `driveSessions` a page. */
  function driven(projectId, directory, after, range, limit) {
    const bound = keyBoundsSql(
      [{ sql: "s.completed_at", direction: "desc", kind: "timestamp" }, { sql: "s.walk_seq", direction: "desc", kind: "integer" }],
      { ...(range.from === undefined ? {} : { from: iso(range.from) }), ...(range.before === undefined ? {} : { before: iso(range.before) }) },
      after && [iso(after[0]), after[1]],
    );
    const sessions = sql(
      `SELECT s.id, s.completed_at, s.walk_seq FROM sessions s INDEXED BY idx_sessions_project_voided_completed
       WHERE s.project_id = ? AND s.voided_at IS NULL ${bound.sql} ORDER BY s.completed_at DESC, s.walk_seq DESC`,
    ).iterate(projectId, ...bound.parameters);
    const touches = sql(
      `SELECT verification_status FROM session_paths INDEXED BY sqlite_autoindex_session_paths_1
       WHERE session_id = ? AND ${NARROW} AND ${DIRECTORY("path_key")} = ? LIMIT 1`,
    );
    const rows = [];
    let last;
    let examined = 0;
    for (const session of sessions) {
      // A time that is no instant has no place in a cursor; its Session is a skip and has no rows.
      if (parseInstant(session.completed_at) !== session.completed_at && fault !== "as-written:drive-reads-any-time") continue;
      if ((examined += 1) > driveSessions) return { rows, more: true, last, cut: "work_budget" };
      const hit = touches.get(session.id, directory);
      if (hit && rows.length === limit) return { rows, more: true };
      last = { session_id: session.id, completed_at: Date.parse(session.completed_at), session_walk_seq: session.walk_seq, ...hit };
      if (hit) rows.push(last);
    }
    return { rows, more: false };
  }

  readers.members = ({ projectId, groupBy = "file", key, range = {}, cursor, limit = 20 }) =>
    read([projectId], (state) => {
      const filter = { projectId, groupBy, key, from: range.from ?? null, before: range.before ?? null };
      const values = cursor === undefined ? undefined : readKeysetCursor(MEMBERS, cursor, { filter }, scope);
      if (values && "outcome" in values) return values;
      if (!state.readable) return { outcome: "members", items: [], completeness: cursor ? { ...state.completeness, nextCursor: cursor } : state.completeness };
      const after = position(values);
      let page;
      let driver = "path";
      if (groupBy === "file") {
        const rows = newestOf(projectId, key, { after, range, limit: limit + 1 });
        page = { rows: rows.slice(0, limit), more: rows.length > limit };
      } else {
        const { found, over } = directFiles(projectId, key);
        driver = over ? "sessions" : "merge";
        page = over ? driven(projectId, key, after, range, limit) : merged(projectId, found, after, range, limit);
      }
      const last = page.last ?? page.rows.at(-1);
      const completeness = pageState(state, MEMBERS, last, page.more, values, { filter });
      if (page.cut && completeness.state === "partial") completeness.reason = page.cut;
      const facts = factsOf(projectId, page.rows);
      return {
        outcome: "members",
        driver,
        items: page.rows.filter((row) => facts.has(row.session_id)).map((row) => ({
          id: row.session_id, title: facts.get(row.session_id).title, completedAt: iso(row.completed_at), status: row.verification_status,
        })),
        completeness,
      };
    });
  return readers;
}
