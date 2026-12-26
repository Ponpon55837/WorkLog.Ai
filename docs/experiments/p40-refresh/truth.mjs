// 真值：每台電腦上「人做過什麼」的樹。每次操作前後在 JavaScript 比對列，變了就是一個節點，上層是那台當時看到的節點。
// 一份比另一份新 ⟺ 它含有另一份的每一個編輯。這裡不讀版本向量、不讀作者、不讀刪除紀錄、不讀 cleared_refs。
import { columnsOf, FIELDS, refsOf, VERSIONED } from "./fields.mjs";

const WRITE_ONCE = new Set(["knowledge.session_id", "knowledge.supersedes_id"]);
const REVIEW = ["review_status", "reviewed_by", "review_reason", "reviewed_at"];
const PLAIN = Object.fromEntries(VERSIONED.map((table) => [table, columnsOf(table, "content", "state")]));
const REFERENCES = Object.fromEntries(
  VERSIONED.map((table) => [table, table === "knowledge_pages" ? [] : refsOf(table)]),
);
const tableOf = (key) => key.slice(0, key.indexOf(" "));
export const idOf = (key) => key.slice(key.indexOf(" ") + 1);

const cellsOf = (table, row) => {
  const cells = {};
  for (const column of PLAIN[table])
    cells[column] = columnsOf(table, "state").includes(column) ? (row[column] ?? null) !== null : (row[column] ?? null);
  if (table === "knowledge" && row.status_overridden) cells.status = "active";
  for (const { column } of REFERENCES[table]) cells[column] = row[column] ?? null;
  return cells;
};
/** 資料庫現在的樣子：引用是欄位裡真正的值。 */
export function read(db) {
  const rows = new Map();
  for (const table of VERSIONED)
    for (const row of db.prepare(`SELECT * FROM ${table} ORDER BY id`).all())
      rows.set(`${table} ${row.id}`, cellsOf(table, row));
  return rows;
}
export function idsOf(db) {
  const all = new Set();
  for (const table of Object.keys(FIELDS))
    for (const { id } of db.prepare(`SELECT id FROM ${table}`).all()) all.add(`${table} ${id}`);
  return all;
}
export const reportsOf = (db) =>
  new Map(
    db
      .prepare("SELECT * FROM knowledge_feedback")
      .all()
      .map((r) => [
        r.id,
        {
          knowledge: r.knowledge_id,
          session: r.session_id,
          kind: r.kind,
          at: r.occurred_at,
          withdrawn: r.reversed_at,
          seen: r.seen_json ? JSON.parse(r.seen_json) : null,
        },
      ]),
  );

const parentsByKey = new Map();
/** 上層：讀產品自己的外鍵（不是 SET NULL 的），加上刪除服務另外刪的三種。 */
function parentsOf(db, table, row) {
  if (!parentsByKey.has(table))
    parentsByKey.set(
      table,
      db
        .prepare(
          `SELECT "from" AS c, "table" AS t FROM pragma_foreign_key_list('${table}') WHERE on_delete <> 'SET NULL'`,
        )
        .all()
        .filter(({ t }) => t in FIELDS),
    );
  const list = parentsByKey.get(table).map(({ c, t }) => `${t} ${row[c]}`);
  if (row.project_id) list.push(`projects ${row.project_id}`);
  if (table === "void_audit") list.push(`sessions ${row.session_id}`);
  if (table === "agent_review_request_items" && row.item_kind === "decision")
    list.push(`sessions ${row.source_session_id}`);
  if (table === "report_summary_replacements") return [`projects ${row.project_id}`];
  return list;
}
export function blockedByTruth(db, gone, tables) {
  const rows = new Map(
    Object.entries(tables).flatMap(([table, list]) => list.map((row) => [`${table} ${row.id}`, row])),
  );
  const memo = new Map();
  const ask = (key) => {
    if (!memo.has(key)) {
      memo.set(key, gone.has(key));
      const row = rows.get(key);
      if (row && !memo.get(key)) memo.set(key, parentsOf(db, tableOf(key), row).some(ask));
    }
    return memo.get(key);
  };
  return new Set([...rows.keys()].filter(ask));
}

const either = (key, column, x, y) => WRITE_ONCE.has(`${tableOf(key)}.${column}`) && (x === null || y === null);
export const alike = (key, x, y) => Object.keys(x).every((c) => x[c] === y[c] || either(key, c, x[c], y[c]));
export const differing = (key, x, y) => Object.keys(x).filter((c) => x[c] !== y[c] && !either(key, c, x[c], y[c]));
/** 資料庫的列是不是這份內容：對象在就要有值，對象不在就要是空的。 */
export function shows(key, now, cells, present) {
  const table = tableOf(key);
  return (
    PLAIN[table].every((c) => now[c] === cells[c]) &&
    REFERENCES[table].every(({ column, target }) => {
      const value = cells[column];
      const here = value !== null && present.has(`${target} ${value}`) ? value : null;
      return now[column] === here || (WRITE_ONCE.has(`${table}.${column}`) && value === null);
    })
  );
}

/** 題目：同一條取代線上，被啟用中的取代者壓住的列和壓住它的列。人改了其中一列的狀態就是回答了整題。 */
export function questionAround(rows, w) {
  const notes = [...rows].filter(([key]) => key.startsWith("knowledge ")).map(([key, cells]) => [idOf(key), cells]);
  const by = new Map(notes);
  const up = (id) => {
    const path = [];
    for (let at = by.get(id)?.supersedes_id; at && by.has(at) && !path.includes(at); at = by.get(at).supersedes_id)
      path.push(at);
    return path;
  };
  const paths = new Map(notes.map(([id]) => [id, up(id)]));
  const loop = (id) => paths.get(id).includes(id);
  const active = (id) => by.get(id).status === "active";
  const held = (id) =>
    active(id) && notes.some(([y]) => y !== id && active(y) && !loop(y) && paths.get(y).includes(id));
  const line = notes
    .map(([id]) => id)
    .filter((id) => id === w || ((paths.get(w).includes(id) || paths.get(id).includes(w)) && !loop(id)));
  const pressed = new Set(line.filter(held));
  const asked = line.filter((id) => active(id) && (pressed.has(id) || paths.get(id).some((p) => pressed.has(p))));
  return asked.includes(w) ? asked : [];
}

/** 所有電腦共用的一棵樹。 */
export class History {
  parents = [];
  /** 舊檔送來的節點：說不出是從哪一份改來的。 */
  unknown = new Set();
  /** 兩份內容一樣：合在一起；知道來歷的那一份取代來歷不明的。 */
  union(x, y) {
    const all = [...x, ...y];
    const known = all.filter((n) => !this.unknown.has(n));
    return new Set(known.length > 0 ? known : all);
  }
  node(heads) {
    this.parents.push([...heads]);
    return new Set([this.parents.length - 1]);
  }
  includes(newer, older) {
    if ([...older].every((n) => newer.has(n))) return true;
    const past = new Set();
    const open = [...newer];
    const floor = Math.min(...older);
    while (open.length > 0) {
      const n = open.pop();
      if (past.has(n) || n < floor) continue;
      past.add(n);
      open.push(...this.parents[n]);
    }
    return [...older].every((n) => past.has(n));
  }
}

/** 一次本機操作之後的真值。`deletes`：永久刪除；它清空的引用不是誰的編輯。 */
export function afterEdit(history, truth, before, after, deletes) {
  const touched = new Set();
  for (const [key, now] of after) {
    const was = before.get(key);
    const mine = truth.rows.get(key);
    if (!mine) {
      truth.rows.set(key, { heads: history.node([]), cells: { ...now } });
      continue;
    }
    const table = tableOf(key);
    const changed = Object.keys(now).filter(
      (c) => now[c] !== was[c] && !(deletes && REFERENCES[table].some(({ column }) => column === c)),
    );
    if (changed.length === 0) continue;
    const cells = { ...mine.cells };
    for (const c of changed) cells[c] = now[c];
    // 複查一筆決策寫的是整組欄位：引用是空的，就是人說沒有。
    if (table === "session_decisions" && changed.some((c) => REVIEW.includes(c)))
      for (const { column } of REFERENCES[table]) cells[column] = now[column];
    truth.rows.set(key, { heads: history.node(mine.heads), cells });
    touched.add(key);
    if (table === "knowledge" && changed.includes("status") && !deletes)
      for (const id of questionAround(before, idOf(key))) touched.add(`knowledge ${id}`);
  }
  for (const key of touched) {
    const mine = truth.rows.get(key);
    if (mine && alikeExactly(before.get(key), after.get(key)))
      truth.rows.set(key, { ...mine, heads: history.node(mine.heads) });
  }
  for (const key of [...truth.rows.keys()]) if (!after.has(key)) truth.rows.delete(key);
}
const alikeExactly = (x, y) => x && y && Object.keys(x).every((c) => x[c] === y[c]);

const earlier = (x, y) => (x && y ? (x < y ? x : y) : (x ?? y));
export function mergeReport(x, y) {
  if (!x) return { ...y };
  return {
    ...x,
    at: earlier(x.at, y.at),
    withdrawn: earlier(x.withdrawn, y.withdrawn),
    seen: x.seen || y.seen ? [...new Set([...(x.seen ?? []), ...(y.seen ?? [])])].sort() : null,
  };
}
/** 從回報算的三欄：[最後確認時間, 最後確認的 Session, 要不要再看一次]。 */
export function confirmation(reports, liveSession) {
  const valid = reports.filter((r) => !r.withdrawn && (r.session === null || liveSession(r.session)));
  const against = valid.filter((r) => r.kind === "contradicted");
  const support = valid.filter(
    (r) => r.kind === "manual_confirm" || (r.kind === "applied" && !against.some((x) => x.session === r.session)),
  );
  const open = against.filter(
    (x) =>
      !support.some((s) =>
        s.kind === "applied" ? s.at >= x.at : s.seen === null ? s.at >= x.at : s.seen.includes(x.session),
      ),
  );
  const top =
    support
      .map((s) => s.at)
      .sort()
      .at(-1) ?? null;
  return { at: top, open: open.length > 0 };
}
