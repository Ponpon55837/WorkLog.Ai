// 接在一起的規則，全部由 fields.mjs 產生。改過的產品（lab.mjs）呼叫 `globalThis.whole`；沒有一條規則自己列欄位。
//
//   擋(x)    ⟺ (表, id) ∈ deletion_record ∨ 擋(檔案裡的上層)
//   取回專案  = 專案那一格連同跟著它刪的都移出紀錄，換作者
//   邏輯值    = 欄位 ?? cleared_refs
//   own(x)   = status_overridden ? 'active' : status
//   內容(x)  = 內容欄，狀態時間只看有沒有值，status 用 own，引用用邏輯值
//   vv       是表的一欄（stamp 的一種），在內容變了才加一；匯入寫檔案的 vv，寫成的和檔案不同才再加一
//
// 匯入是整批的：本機的列用產品已經讀好的 existingRowsById（連 vv 一起讀），對象與紀錄每張表讀一次，句子一個資料庫只
// prepare 一次，寫完的列不再讀回（寫進去的就是計劃的那一列）。
//
// `asRuled`：把某一處改回裁定的字面（發現的反例用）。`off`：刪掉一條規則（第 7 節用）。`wrong`：改壞一條式子（第 9 節用）。
import { randomBytes } from "node:crypto";
import { answered, chainsOf } from "./answer.mjs";
import { rederive, seenNow } from "./confirm.mjs";
import {
  columnsOf,
  contentColumns,
  FIELDS,
  MORE_PARENTS,
  parentsOf,
  RECORDED,
  refsOf,
  REFS,
  VERSIONED,
} from "./fields.mjs";
import { prepared as P } from "./prepared.mjs";
import { settle } from "./held.mjs";

/** 建立時就定了、人不會清掉的引用：有值的永遠贏過沒有值的。 */
const WRITE_ONCE = new Set(["knowledge.session_id", "knowledge.supersedes_id", "knowledge_candidates.session_id"]);
/** 每一次複查都會寫的欄位。 */
const REVIEW = {
  session_decisions: ["review_status", "reviewed_by", "reviewed_at"],
  knowledge_candidates: ["status", "reviewed_by", "decided_at"],
};
const CURSOR = "knowledge_pages.checked_through_session_id";
const nameOf = ({ table, column }) => `${table}.${column}`;

export const whole = {
  asRuled: new Set(),
  off: new Set(),
  wrong: new Set(),
  import: undefined,
  bumped: 0,
  answeredRows: new Set(),
  rewritten: [],
  verdicts: new Map(),
};
globalThis.whole = whole;
const { asRuled, off, wrong } = whole;
/** 裁定字面要的群組多一個：最後確認的 Session（第 3 點之後它是推導欄）。 */
const LAST_CONFIRMED = {
  table: "knowledge",
  column: "last_confirmed_session_id",
  target: "sessions",
  second: "last_confirmed_at",
};
const REFS_OF = new Map(Object.keys(FIELDS).map((table) => [table, refsOf(table)]));
const refs = (table) => {
  const all = table ? REFS_OF.get(table) : REFS;
  return asRuled.has("last confirmation is a cleared reference") && (!table || table === "knowledge")
    ? [...all, LAST_CONFIRMED]
    : all;
};

// ---- 版本
const REPLICA = "(SELECT replica FROM version_local)";
const PATH = "(SELECT path FROM version_local)";
export const ALLOCATE = `json_set(vv, ${PATH}, COALESCE(json_extract(vv, ${PATH}), 0) + 1)`;
const ownSql = (side) => `(CASE WHEN ${side}.status_overridden THEN 'active' ELSE ${side}.status END)`;
export const recordSql = (table, column, id = "NEW.id") =>
  `(SELECT value FROM cleared_refs WHERE tbl = '${table}' AND id = ${id} AND col = '${column}')`;

function changedSql(table) {
  const terms = [];
  for (const column of contentColumns(table)) {
    if (columnsOf(table, "state").includes(column) && !wrong.has("a state time counts by its value"))
      terms.push(`(NEW.${column} IS NULL) IS NOT (OLD.${column} IS NULL)`);
    else if (table === "knowledge" && column === "status" && !wrong.has("a flip is a version"))
      terms.push(`${ownSql("NEW")} IS NOT ${ownSql("OLD")}`);
    else if (columnsOf(table, "ref").includes(column)) {
      if (wrong.has("a clearing is a version")) terms.push(`NEW.${column} IS NOT OLD.${column}`);
      // 裁定的字面：清空不算；放回（NULL → 值）卻算。
      else if (asRuled.has("put back is a version"))
        terms.push(`(NEW.${column} IS NOT OLD.${column} AND NEW.${column} IS NOT NULL)`);
      else if (!WRITE_ONCE.has(`${table}.${column}`))
        terms.push(
          `(NEW.${column} IS NOT OLD.${column} AND NEW.${column} IS NOT NULL AND NEW.${column} IS NOT ${recordSql(table, column)})`,
        );
    } else terms.push(`NEW.${column} IS NOT OLD.${column}`);
  }
  if (wrong.has("a write time is content")) terms.push("NEW.updated_at IS NOT OLD.updated_at");
  return terms.join("\n OR ");
}
export const newAuthor = () => randomBytes(8).toString("base64url");

/** 一次的升級步驟（實作時是 migration）。`author` 之後由 `setAuthor` 換。 */
export function install(db) {
  db.exec(`ALTER TABLE knowledge ADD COLUMN status_overridden INTEGER NOT NULL DEFAULT 0 CHECK (status_overridden = 0 OR (status_overridden = 1 AND status = 'archived'));
    ALTER TABLE knowledge_feedback ADD COLUMN seen_json TEXT CHECK (seen_json IS NULL OR kind = 'manual_confirm');
    CREATE TABLE version_local (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), replica TEXT NOT NULL, path TEXT NOT NULL GENERATED ALWAYS AS ('$.' || json_quote(replica)) VIRTUAL, deleting TEXT, incoming TEXT);
    CREATE TABLE deletion_record (tbl TEXT NOT NULL, id TEXT NOT NULL, with_project TEXT, PRIMARY KEY (tbl, id)) WITHOUT ROWID;
    CREATE TABLE cleared_refs (tbl TEXT NOT NULL, id TEXT NOT NULL, col TEXT NOT NULL, value TEXT NOT NULL, at TEXT, PRIMARY KEY (tbl, id, col)) WITHOUT ROWID;
    INSERT INTO version_local (singleton, replica) VALUES (1, '${newAuthor()}')`);
  for (const table of VERSIONED) {
    const columns = [
      ...contentColumns(table),
      ...(table === "knowledge" ? ["status_overridden"] : []),
      ...(wrong.has("a write time is content") ? ["updated_at"] : []),
    ].filter((c) => c !== "updated_at" || table !== "session_decisions");
    const present = new Set(
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map(({ name }) => name),
    );
    const previous = ["walk_seq", "change_seq", "content_seq"].filter((stamp) => present.has(stamp));
    db.exec(
      whole.stamped(db, {
        table,
        stamps: [...previous, "vv"],
        previous,
        changes: whole.changes[table].length > 0 ? whole.changes[table] : undefined,
        content: table === "sessions" ? whole.sessionClasses : undefined,
      }),
    );
    const condition =
      table === "session_decisions"
        ? changedSql(table).replace("\n OR NEW.updated_at IS NOT OLD.updated_at", "")
        : changedSql(table);
    db.exec(`UPDATE ${table} SET vv = json_object(${REPLICA}, 1);
      CREATE TRIGGER trg_version_${table}_update AFTER UPDATE OF ${columns.join(", ")} ON ${table}
        WHEN ${[...previous, "vv"].map((stamp) => `NEW.${stamp} IS OLD.${stamp}`).join(" AND ")} AND (${condition}) BEGIN
        UPDATE ${table} SET vv = ${ALLOCATE} WHERE rowid = NEW.rowid; END;`);
  }
  // 只給檢查程式讀：一處看所有帶版本的列。產品沒有這個 view。
  db.exec(`CREATE VIEW row_versions AS ${VERSIONED.map((table) => `SELECT '${table}' AS tbl, id, vv FROM ${table}`).join(" UNION ALL ")};
    CREATE TRIGGER trg_row_versions INSTEAD OF UPDATE OF vv ON row_versions BEGIN
      ${VERSIONED.map((table) => `UPDATE ${table} SET vv = NEW.vv WHERE NEW.tbl = '${table}' AND id = NEW.id;`).join("\n      ")} END;`);
  for (const table of RECORDED)
    if (!(wrong.has("reports are not recorded") && table === "report_summaries"))
      db.exec(
        `CREATE TRIGGER trg_deleted_${table} AFTER DELETE ON ${table} BEGIN INSERT OR REPLACE INTO deletion_record VALUES ('${table}', OLD.id, (SELECT deleting FROM version_local)); END`,
      );
  for (const ref of refs()) {
    const { table, column } = ref;
    db.exec(`CREATE TRIGGER trg_ref_gone_${table}_${column} AFTER DELETE ON ${table} BEGIN
        DELETE FROM cleared_refs WHERE tbl = '${table}' AND id = OLD.id AND col = '${column}'; END;
      CREATE TRIGGER trg_ref_set_${table}_${column} AFTER UPDATE OF ${column} ON ${table} WHEN NEW.${column} IS NOT NULL AND NEW.${column} IS NOT ${recordSql(table, column)} BEGIN
        DELETE FROM cleared_refs WHERE tbl = '${table}' AND id = NEW.id AND col = '${column}'; END;`);
    // 人複查了這一列而引用是空的，就是人說「沒有」：舊的紀錄不能再當它的值。遮蔽改的是文字，不算複查。
    if (
      !WRITE_ONCE.has(nameOf(ref)) &&
      nameOf(ref) !== CURSOR &&
      !ref.second &&
      !asRuled.has("a record outlives the person's change")
    )
      db.exec(`CREATE TRIGGER trg_ref_said_${table}_${column} AFTER UPDATE OF ${REVIEW[table].join(", ")} ON ${table} WHEN NEW.${column} IS NULL AND (${REVIEW[table].map((c) => `NEW.${c} IS NOT OLD.${c}`).join(" OR ")}) BEGIN
        DELETE FROM cleared_refs WHERE tbl = '${table}' AND id = NEW.id AND col = '${column}'; END`);
  }
}
export const authorOf = (db) => db.prepare("SELECT replica FROM version_local").get().replica;
/** 還原與取回走同一條：之後的編輯不能和被退掉的那些用同一個名字。 */
export function setAuthor(db, author = newAuthor()) {
  db.prepare("UPDATE version_local SET replica = ?").run(author);
}

// ---- 內容與判定
/** 每張表的內容欄，各附怎麼比：狀態時間只看有沒有值；建立時就定的引用，一邊沒有值（升級前清掉的、舊檔沒有的）不算不同。 */
const COMPARED = new Map(
  VERSIONED.map((table) => {
    const states = new Set(columnsOf(table, "state"));
    return [
      table,
      contentColumns(table).map((name) => ({
        name,
        state: states.has(name),
        once: WRITE_ONCE.has(`${table}.${name}`),
      })),
    ];
  }),
);
/** 兩列的內容一不一樣；兩邊都是邏輯值、status 都是 own（產品讀本機的列時就這樣讀）。 */
function sameContent(table, x, y) {
  const byValue = wrong.has("a state time counts by its value");
  const strict = asRuled.has("an empty reference is another content");
  for (const { name, state, once } of COMPARED.get(table)) {
    const [a, b] = [x[name] ?? null, y[name] ?? null];
    if (a === b) continue;
    if (state && !byValue && (a === null) === (b === null)) continue;
    if (once && !strict && (a === null || b === null)) continue;
    return false;
  }
  return true;
}
export const covers = (x, y) => Object.keys(y).every((author) => (x[author] ?? 0) >= y[author]);
export const joined = (x, y) =>
  Object.fromEntries(
    [...new Set([...Object.keys(x), ...Object.keys(y)])].sort().map((a) => [a, Math.max(x[a] ?? 0, y[a] ?? 0)]),
  );
const plusOne = (vv, author) => ({ ...vv, [author]: (vv[author] ?? 0) + 1 });
const text = (vv) => JSON.stringify(joined(vv, {}));
/** 兩個版本（文字；寫法固定，所以文字相同就是同一個版本，不用解析）。 */
function decide(fileText, localText) {
  if (fileText === localText && fileText !== "{}") return "equal";
  const [file, local] = [JSON.parse(fileText), JSON.parse(localText)];
  const unknown = Object.keys(file).length === 0 || Object.keys(local).length === 0;
  if (unknown && !wrong.has("an empty vector is older")) return "unknown";
  const [up, down] = [covers(file, local), covers(local, file)];
  if (!up && !down && wrong.has("divergence applies")) return "apply";
  return up && down ? "equal" : up ? "apply" : down ? "keep" : "diverged";
}
const LISTED = new Set(["diverged", "unknown", "equal"]);
export const vectorsOf = (db) =>
  new Map(
    db
      .prepare("SELECT tbl, id, vv FROM row_versions")
      .all()
      .map(({ tbl, id, vv }) => [`${tbl} ${id}`, vv]),
  );

// ---- 引用
const entriesOf = (db, table) => P(db, "SELECT id, col, value, at FROM cleared_refs WHERE tbl = ?").all(table);
whole.overlay = (db, table, rows) => {
  if (off.has("cleared references") || refs(table).length === 0 || rows.length === 0) return rows;
  const entries = entriesOf(db, table);
  if (entries.length === 0) return rows;
  const byRow = Map.groupBy(entries, ({ id }) => id);
  return rows.map((row) => {
    const mine = byRow.get(String(row.id));
    return mine ? withEntries(row, mine) : row;
  });
};
function withEntries(row, entries) {
  const out = { ...row };
  for (const { col, value, at } of entries) {
    if ((row[col] ?? null) !== null) continue;
    out[col] = value;
    if (col === LAST_CONFIRMED.column) out[LAST_CONFIRMED.second] = at;
  }
  return out;
}
/** 一張表匯出的列：清空的引用帶著原本的值，紀錄整張表讀一次。版本另外放（`vectorsOf`），格式不變。 */
whole.exporting = function* (db, table, rows) {
  const entries =
    wrong.has("export the emptied column") || off.has("cleared references") || refs(table).length === 0
      ? []
      : entriesOf(db, table);
  const byRow = Map.groupBy(entries, ({ id }) => id);
  for (const row of rows) {
    const mine = byRow.get(String(row.id));
    yield mine ? withEntries(row, mine) : row;
  }
};
/** 匯入讀本機的列要多讀的一欄：版本和內容同一次讀。匯出的列不讀它。 */
whole.localColumns = (table) => (VERSIONED.includes(table) ? ", vv" : "");
/** 看上層的時候不看引用：先拿掉，看完放回。 */
whole.withoutRefs = (table, row, look) => {
  const columns = refs(table).flatMap(({ column, second }) => (second ? [column, second] : [column]));
  if (columns.length === 0) return look();
  const values = columns.map((column) => row[column]);
  for (const column of columns) row[column] = null;
  const issue = look();
  columns.forEach((column, i) => (row[column] = values[i]));
  return issue;
};
const ONCE_OF = new Map(
  Object.keys(FIELDS).map((table) => [
    table,
    REFS_OF.get(table)
      .filter((ref) => WRITE_ONCE.has(nameOf(ref)))
      .map(({ column }) => column),
  ]),
);
whole.writeOnce = (table, row, stored) => {
  const columns = ONCE_OF.get(table);
  if (stored) for (const column of columns) row[column] ??= stored[column] ?? null;
  return columns;
};
/** 複查請求和 Knowledge 在哪個專案都算在；Session 要在同一個專案。 */
const ANYWHERE = new Set(["agent_review_requests", "knowledge"]);
const placeOf = (target, id, projectId) => (ANYWHERE.has(target) ? id : `${projectId} ${id}`);
const available = (db, { target }, id, projectId) =>
  ANYWHERE.has(target)
    ? P(db, `SELECT 1 FROM ${target} WHERE id = ?`).get(id) !== undefined
    : P(db, `SELECT 1 FROM ${target} WHERE id = ? AND project_id = ?`).get(id, projectId) !== undefined;
const store = (db, table, id, column, value, at = null) =>
  off.has("cleared references") ||
  P(db, "INSERT OR REPLACE INTO cleared_refs VALUES (?, ?, ?, ?, ?)").run(table, id, column, value, at);
const forget = (db, table, id, column) =>
  P(db, "DELETE FROM cleared_refs WHERE tbl = ? AND id = ? AND col = ?").run(table, id, column);
/** 要寫的這張表：引用的對象哪些在（每個對象表讀一次），哪些引用現在有紀錄。同一張表裡的對象隨寫隨加。 */
function targetsHere(table) {
  const { db, plan, targets } = whole.import;
  if (targets.has(table)) return targets.get(table);
  const rows = writtenRows(plan, table);
  const here = new Map();
  for (const [target, columns] of Map.groupBy(refs(table), ({ target }) => target)) {
    const ids = new Set(rows.flatMap((row) => columns.flatMap(({ column }) => row[column] ?? [])));
    const found = P(db, `SELECT id, project_id FROM ${target} WHERE id IN (SELECT value FROM json_each(?))`).all(
      JSON.stringify([...ids]),
    );
    here.set(target, new Set(found.map(({ id, project_id }) => placeOf(target, id, project_id))));
  }
  const kept = new Set(entriesOf(db, table).map(({ id, col }) => `${id} ${col}`));
  targets.set(table, { here, kept });
  return targets.get(table);
}
const writtenRows = (plan, table) =>
  plan.rows[table].flatMap(({ row, disposition }) => (disposition === "add" || disposition === "update" ? [row] : []));
/** 一列寫進欄位的樣子，和寫不進去的那些的紀錄。 */
whole.split = (table, row) => {
  const columns = refs(table);
  if (columns.length === 0) return { row, after: () => undefined };
  const { db } = whole.import;
  const { here, kept } = targetsHere(table);
  const id = String(row.id);
  const missing = columns.filter(
    ({ column, target }) =>
      typeof row[column] === "string" && !here.get(target).has(placeOf(target, row[column], row.project_id)),
  );
  const out = missing.length === 0 ? row : { ...row };
  for (const { column, second } of missing) {
    out[column] = null;
    if (second) out[second] = null;
  }
  return {
    row: out,
    after: () => {
      here.get(table)?.add(placeOf(table, id, row.project_id));
      for (const { column } of columns) if (kept.has(`${id} ${column}`)) forget(db, table, id, column);
      for (const { column, second } of missing) store(db, table, id, column, row[column], second ? row[second] : null);
    },
  };
};
/** 對象回來了就放回欄位。游標只在它就是讀到的位置時放回（裁定 9）；讀到別處了，那筆紀錄就過期，直接刪。頁的游標結算之後才跑。 */
whole.putBack = (db) => {
  if (off.has("put back")) return;
  for (const { table, column, target, second } of refs())
    for (const { id, value, at } of P(db, "SELECT id, value, at FROM cleared_refs WHERE tbl = ? AND col = ?").all(
      table,
      column,
    )) {
      const read = [column, "project_id", ...(`${table}.${column}` === CURSOR ? ["covered_through_session_id"] : [])];
      const row = P(db, `SELECT ${read.join(", ")} FROM ${table} WHERE id = ?`).get(id);
      const mayReturn =
        `${table}.${column}` !== CURSOR ||
        wrong.has("the cursor returns anywhere") ||
        row.covered_through_session_id === value;
      const stale = !mayReturn && !asRuled.has("a stale cursor record stays");
      if (!stale && !available(db, { target }, value, row.project_id)) continue;
      if (row[column] === null && mayReturn)
        P(db, `UPDATE ${table} SET ${column} = ?${second ? `, ${second} = ?` : ""} WHERE id = ?`).run(
          value,
          ...(second ? [at] : []),
          id,
        );
      forget(db, table, id, column);
    }
};
whole.beforeClearing = (db, sessionId) => {
  if (off.has("cleared references")) return;
  for (const { table, column, target, second } of refs())
    if (target === "sessions")
      db.prepare(
        `INSERT OR REPLACE INTO cleared_refs SELECT '${table}', id, '${column}', ${column}, ${second ?? "NULL"} FROM ${table} WHERE ${column} = ?`,
      ).run(sessionId);
};

// ---- 刪除紀錄
/** 紀錄讀一次；從它開始沿上層欄往下傳，直到沒有新的列。空的紀錄什麼都不擋。 */
export function blockedIds(db, tables) {
  const out = new Map();
  if (off.has("deletion record")) return out;
  const still = wrong.has("take back keeps what went with it")
    ? "WHERE r.with_project IS NULL OR EXISTS (SELECT 1 FROM deletion_record p WHERE p.tbl = 'projects' AND p.id = r.with_project)"
    : "";
  const recorded = P(db, `SELECT r.tbl, r.id FROM deletion_record r ${still}`).all();
  if (recorded.length === 0) return out;
  const gone = new Map(Object.keys(tables).map((table) => [table, new Set()]));
  for (const { tbl, id } of recorded) gone.get(tbl)?.add(id);
  for (let more = true; more;) {
    more = false;
    for (const [table, rows] of Object.entries(tables)) {
      const [mine, up] = [gone.get(table), UP.get(table)];
      if (wrong.has("own ID alone")) continue;
      for (const row of rows) {
        const id = String(row.id);
        if (mine.has(id)) continue;
        if (up.some(([target, column]) => gone.get(target).has(row[column])) || namedElsewhere(table, row, gone)) {
          mine.add(id);
          more = true;
        }
      }
    }
  }
  for (const [table, rows] of Object.entries(tables)) {
    const mine = gone.get(table);
    out.set(
      table,
      mine.size === 0 ? mine : new Set(rows.flatMap(({ id }) => (mine.has(String(id)) ? [String(id)] : []))),
    );
  }
  return out;
}
const UP = new Map(
  Object.keys(FIELDS).map((table) => [
    table,
    [
      ...columnsOf(table, "parent").map((column) => [FIELDS[table].to[column], column]),
      ...columnsOf(table, "project").map((column) => ["projects", column]),
    ],
  ]),
);
/** 上層要看列的內容才知道的（偏好、清單項目、取代紀錄）。 */
const namedElsewhere = (table, row, gone) =>
  (table in MORE_PARENTS || table === "report_summary_replacements") &&
  upOf(table, row).some(([target, id]) => gone.get(target)?.has(id));
/** 取代紀錄是關於一組報告的事實：中間那一版刪了它還在（產品既有的規則），所以報告不是它的上層。 */
const upOf = (table, row) =>
  table === "report_summary_replacements" && asRuled.has("a replacement belongs to its reports")
    ? [...parentsOf(table, row), ["report_summaries", row.replaced_id], ["report_summaries", row.replaced_by_id]]
    : parentsOf(table, row);
whole.filter = (db, tables) => {
  const ids = blockedIds(db, tables);
  whole.import.blocked = ids;
  for (const [table, blocked] of ids)
    if (blocked.size > 0) tables[table] = tables[table].filter((row) => !blocked.has(String(row.id)));
};
/** 刪專案的服務在交易頭尾呼叫：這段時間刪掉的列記下是跟著哪個專案走的。 */
whole.deleting = (db, projectId) => db.prepare("UPDATE version_local SET deleting = ?").run(projectId);
/** 取回：專案和跟著它刪掉的都移出紀錄；單獨刪掉的還擋著。只移出專案那一格不夠（隨機歷史種子 1029）。 */
export function takeBack(db, file, projectId) {
  const rows = [["projects", projectId]];
  if (asRuled.has("take back every row of the file"))
    for (const table of RECORDED)
      for (const row of file.bundle.tables[table] ?? [])
        if (row.project_id === projectId) rows.push([table, String(row.id)]);
  const remove = db.prepare("DELETE FROM deletion_record WHERE tbl = ? AND id = ?");
  for (const [table, id] of rows) remove.run(table, id);
  if (!wrong.has("take back keeps what went with it") && !asRuled.has("take back every row of the file"))
    db.prepare("DELETE FROM deletion_record WHERE with_project = ?").run(projectId);
  if (!wrong.has("take back keeps the author")) setAuthor(db);
}

// ---- 旗標、回答、再確認（本機交易裡）
const open = [];
whole.begin = (db, ids) => open.push(chainsOf(db, ids));
whole.local = (db, id) => {
  const before = open.pop();
  if (!off.has("flag")) settle(db, [id], wrong.has("held one step") ? "one step" : undefined);
  if (before && !off.has("answer")) {
    const others = answered(db, before, ALLOCATE);
    whole.bumped += others.length;
    for (const each of others) whole.answeredRows.add(`knowledge ${each}`);
  }
};
whole.isHeld = (db, id) => Boolean(db.prepare("SELECT status_overridden AS n FROM knowledge WHERE id = ?").get(id)?.n);
whole.itemsOf = (db, sessions) =>
  db
    .prepare(
      "SELECT DISTINCT knowledge_id AS id FROM knowledge_feedback WHERE session_id IN (SELECT value FROM json_each(?))",
    )
    .all(JSON.stringify(sessions))
    .map(({ id }) => id);
whole.reported = (db, ids, confirmation) => {
  if (confirmation && !off.has("seen")) {
    const { knowledge_id: id } =
      db
        .prepare("SELECT knowledge_id FROM knowledge_feedback WHERE id = ? AND kind = 'manual_confirm'")
        .get(confirmation) ?? {};
    if (id)
      db.prepare("UPDATE knowledge_feedback SET seen_json = ? WHERE id = ?").run(
        wrong.has("confirm sees nothing") ? "[]" : seenNow(db, id),
        confirmation,
      );
  }
  rederive(db, ids, wrong);
};
/** 同一筆回報的兩份：較早的時間、較早的撤回、看過的反駁取聯集。回傳 false 時照產品的一般規則。 */
whole.mergeFeedback = (current, row) => {
  if (off.has("report merge")) return false;
  // 裁定的字面「寫入後不改」：兩份不同就照不可變的列處理。
  if (asRuled.has("seen is never merged") && (current.seen_json ?? null) !== (row.seen_json ?? null)) return false;
  const withdrawn = [current.reversed_at, row.reversed_at].filter(Boolean).sort()[0] ?? null;
  row.reversed_at = wrong.has("a withdrawal is not merged") ? (current.reversed_at ?? null) : withdrawn;
  if (row.occurred_at > current.occurred_at) row.occurred_at = current.occurred_at;
  if (!asRuled.has("seen is never merged")) {
    const lists = [current.seen_json, row.seen_json]
      .filter((list) => typeof list === "string")
      .map((list) => JSON.parse(list));
    row.seen_json = lists.length > 0 ? JSON.stringify([...new Set(lists.flat())].sort()) : null;
  }
  return true;
};

// ---- 匯入
const keyOf = (table, id) => `${table} ${id}`;
/** 在計劃與寫入之間共用的狀態。`choices`：人對列出的列選「file」或「local」。 */
export function startImport(db, file, { strategy = "newer-wins", choices = new Map(), keep = false } = {}) {
  const sent = new Map(
    VERSIONED.map((table) => [table, new Map((file.bundle.tables[table] ?? []).map((row) => [String(row.id), row]))]),
  );
  const versionOf = (key) => file.vectors?.get(key) ?? "{}";
  whole.import = {
    db,
    strategy,
    choices,
    keep,
    sent,
    versionOf,
    // 檢查程式問「這兩份是什麼版本」時用。
    local: { get: (key) => ({ vv: JSON.parse(localVersion(...splitKey(key)) ?? "{}") }) },
    theirs: { get: (key) => ({ vv: JSON.parse(versionOf(key)) }) },
    verdicts: new Map(VERSIONED.map((table) => [table, new Map()])),
    replica: authorOf(db),
    versions: new Map(),
    blocked: new Map(),
    targets: new Map(),
    stamps: new Map(),
    touched: [],
  };
  return whole.import;
}
const splitKey = (key) => [key.slice(0, key.indexOf(" ")), key.slice(key.indexOf(" ") + 1)];
const localVersion = (table, id) => whole.import.existing[table].get(id)?.vv;
/** 計劃一讀好本機的列就判定每一列：先比內容，不同才比版本。遮蔽之前的那份檔案才是版本說的內容。 */
whole.judge = (_db, existing) => {
  const { sent, verdicts, versionOf } = whole.import;
  whole.import.existing = existing;
  for (const [table, rows] of sent) {
    const byId = new Map();
    verdicts.set(table, byId);
    for (const [id, row] of rows) {
      const here = existing[table].get(id);
      const verdict =
        here === undefined
          ? "add"
          : sameContent(table, here, row)
            ? "same"
            : decide(versionOf(keyOf(table, id)), here.vv);
      byId.set(id, verdict);
      whole.verdicts.set(verdict, (whole.verdicts.get(verdict) ?? 0) + 1);
    }
  }
};
const verdictOf = (table, id) => whole.import.verdicts.get(table)?.get(id);
const choiceOf = (table, id) =>
  whole.import.choices.size > 0 ? whole.import.choices.get(keyOf(table, id)) : undefined;
whole.order = (table, row, byTime) => {
  const id = String(row.id);
  const verdict = whole.import && verdictOf(table, id);
  if (verdict === undefined) return byTime;
  const choice = choiceOf(table, id);
  if (choice) return choice === "file" ? "newer" : "older";
  if (verdict === "same") return whole.import.strategy === "newer-wins" ? (byTime ?? "older") : "older";
  return { apply: "newer", keep: "older" }[verdict];
};
whole.chosen = (table, row) => whole.import !== undefined && choiceOf(table, String(row.id)) === "file";
whole.newerTitle = (row, byTime) => {
  const id = String(row.id);
  const choice = choiceOf("knowledge_pages", id);
  if (choice) return choice === "file";
  const verdict = verdictOf("knowledge_pages", id);
  return verdict === "same" ? byTime : verdict === "apply";
};
whole.before = (db, plan) => {
  whole.import.plan = plan;
  const earlier = whole.import.existing.knowledge;
  whole.import.touched = writtenRows(plan, "knowledge").flatMap((row) => {
    const before = earlier.get(String(row.id))?.supersedes_id;
    return before ? [String(row.id), before] : [String(row.id)];
  });
};
/** 計劃的這一列寫下去之後的版本；不帶版本的表和檔案裡沒有的列沒有（trigger 給它自己的）。 */
function versionAfter(table, row) {
  const id = String(row.id);
  const verdict = verdictOf(table, id);
  if (verdict === undefined || wrong.has("the file's vector is not written")) return undefined;
  const { existing, sent, versionOf, replica, strategy } = whole.import;
  const [here, there] = [existing[table].get(id), versionOf(keyOf(table, id))];
  const both = () => (here.vv === there ? there : text(joined(JSON.parse(here.vv), JSON.parse(there))));
  if (here && choiceOf(table, id) === "file") return text(plusOne(JSON.parse(both()), replica));
  if (verdict === "same") return both();
  const [copy, vv] =
    verdict === "add" || (verdict === "apply" && strategy === "newer-wins")
      ? [sent.get(table).get(id), there]
      : [here, here.vv];
  if (sameContent(table, row, copy)) return vv;
  whole.rewritten.push(keyOf(table, id));
  return wrong.has("no comparison after the write") ? vv : text(plusOne(JSON.parse(vv), replica));
}
/** 新增的列：插入時的那一次 stamp 就寫檔案的版本。相鄰的列多半同一個版本，換了才寫一次。 */
const announce = (vv) => {
  const { db } = whole.import;
  if (whole.import.incoming === vv) return;
  whole.import.incoming = vv;
  P(db, "UPDATE version_local SET incoming = ?").run(vv);
};
whole.adding = (table, row) => {
  const versions = whole.import.versions.get(table);
  if (versions) announce(versions.get(String(row.id)) ?? null);
};
/** 更新的列：整張表的版本一句寫完。 */
whole.updated = (table, row) => {
  const id = String(row.id);
  const vv = whole.import.versions.get(table)?.get(id);
  if (vv !== undefined) later(table, id, vv);
};
const later = (table, id, vv) => {
  const { stamps } = whole.import;
  if (!stamps.has(table)) stamps.set(table, {});
  stamps.get(table)[id] = vv;
};
function writeStamps() {
  const { db, stamps } = whole.import;
  for (const [table, rows] of stamps)
    P(
      db,
      `UPDATE ${table} SET vv = v.value FROM (SELECT key, value FROM json_each(?)) v WHERE ${table}.id = v.key AND ${table}.vv <> v.value`,
    ).run(JSON.stringify(rows));
  stamps.clear();
}
/** 計劃的每一列都寫完了；之後的寫入是這台自己的。 */
whole.placed = () => {
  announce(null);
  writeStamps();
};
/** 計劃定了，每一列之後的版本就定了：全部算好，本機的列和檔案的列就可以放手，不留到寫完。 */
whole.sentReports = (plan) => {
  const { existing, versions, verdicts, versionOf, replica } = whole.import;
  for (const [table, byId] of verdicts) {
    const mine = new Map();
    for (const row of writtenRows(plan, table)) {
      const vv = versionAfter(table, row);
      if (vv !== undefined) mine.set(String(row.id), vv);
    }
    versions.set(table, mine);
    const written = new Set(writtenRows(plan, table).map(({ id }) => String(id)));
    for (const [id, verdict] of byId) {
      const local = existing[table].get(id)?.vv;
      const there = versionOf(keyOf(table, id));
      const answer = choiceOf(table, id) === "local";
      if (local === undefined || written.has(id) || (!answer && (verdict !== "same" || local === there))) continue;
      const both = joined(JSON.parse(local), JSON.parse(there));
      if (answer) later(table, id, wrong.has("a choice is no version") ? local : text(plusOne(both, replica)));
      else later(table, id, text(both));
    }
  }
  whole.import.derive = {
    items: writtenRows(plan, "knowledge").map(({ id }) => String(id)),
    // 寫下的回報，和這台沒有這個 ID 的（同一件事兩台各記一筆）。其他的沒有改變任何推導。
    reports: plan.rows.knowledge_feedback.flatMap(({ row, disposition }) =>
      disposition === "add" || disposition === "update" || !existing.knowledge_feedback.has(String(row.id))
        ? [row]
        : [],
    ),
    sessions: writtenRows(plan, "sessions").map(({ id }) => String(id)),
  };
  if (!whole.import.keep) whole.import.existing = whole.import.sent = undefined;
};
/** 尾端：旗標、放回引用、推導三欄；都不配發。 */
whole.after = (db) => {
  const { touched, derive } = whole.import;
  if (!off.has("flag")) settle(db, touched, wrong.has("held one step") ? "one step" : undefined);
  const items = new Set([...derive.items, ...whole.itemsOf(db, derive.sessions)]);
  // 同一件事兩台各記一筆（ID 不同）：留本機那一列，時間取較早。
  const doubles = derive.reports.filter((row) => row.session_id);
  for (const { id, at } of P(
    db,
    `SELECT f.id, MIN(e.value ->> 4) AS at FROM json_each(?) e CROSS JOIN knowledge_feedback f
     ON f.knowledge_id = e.value ->> 0 AND f.session_id = e.value ->> 1 AND f.kind = e.value ->> 2 AND f.id <> e.value ->> 3
     GROUP BY f.id HAVING at < f.occurred_at`,
  ).all(JSON.stringify(doubles.map((r) => [r.knowledge_id, r.session_id, r.kind, r.id, r.occurred_at]))))
    P(db, "UPDATE knowledge_feedback SET occurred_at = ? WHERE id = ?").run(at, id);
  for (const row of derive.reports) items.add(String(row.knowledge_id));
  rederive(db, items, wrong);
};
/** 這次匯入之後要給人看的列。 */
export function listedOf({ verdicts, choices, strategy, blocked }) {
  const listed = new Map();
  for (const [table, byId] of verdicts)
    for (const [id, verdict] of byId) {
      if (verdict === "same" || verdict === "add") continue;
      const key = keyOf(table, id);
      if (choices.has(key) || blocked.get(table)?.has(id)) continue;
      if (LISTED.has(verdict)) listed.set(key, verdict);
      else if (verdict === "apply" && strategy !== "newer-wins") listed.set(key, "newer in the file");
    }
  return listed;
}
