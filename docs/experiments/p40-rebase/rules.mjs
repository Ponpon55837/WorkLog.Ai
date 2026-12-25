// 接在一起的規則，全部由 fields.mjs 產生。改過的產品（lab.mjs）呼叫 `globalThis.whole`；沒有一條規則自己列欄位。
//
//   擋(x)    ⟺ ((表, id) ∈ deletion_record ∧ (單獨刪的 ∨ 帶走它的專案還在紀錄裡)) ∨ 擋(檔案裡的上層)
//   取回專案  = 專案那一格移出紀錄，換作者
//   邏輯值    = 欄位 ?? cleared_refs
//   own(x)   = status_overridden ? 'active' : status
//   內容(x)  = 內容欄，狀態時間只看有沒有值，status 用 own，引用用邏輯值
//   vv       在內容變了才加一；匯入寫完一列就寫檔案的 vv，寫成的和檔案不同才再加一
//
// `asRuled`：把某一處改回裁定的字面（發現的反例用）。`off`：刪掉一條規則（第 7 節用）。`wrong`：改壞一條式子（第 9 節用）。
import { randomBytes } from "node:crypto";
import { answered, chainsOf } from "./answer.mjs";
import { rederive, seenNow } from "./confirm.mjs";
import { columnsOf, contentColumns, parentsOf, RECORDED, refsOf, REFS, VERSIONED } from "./fields.mjs";
import { settle } from "./held.mjs";

/** 建立時就定了、人不會清掉的引用：有值的永遠贏過沒有值的。 */
const WRITE_ONCE = new Set(["knowledge.session_id", "knowledge.supersedes_id", "knowledge_candidates.session_id"]);
const CURSOR = "knowledge_pages.checked_through_session_id";
const nameOf = ({ table, column }) => `${table}.${column}`;

export const whole = {
  trial: new Set((process.env.WHOLE_TRIAL ?? "").split(";").filter(Boolean)),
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
const { trial, asRuled, off, wrong } = whole;
/** 裁定字面要的群組多一個：最後確認的 Session（第 3 點之後它是推導欄）。 */
const LAST_CONFIRMED = {
  table: "knowledge",
  column: "last_confirmed_session_id",
  target: "sessions",
  second: "last_confirmed_at",
};
const refs = (table) => {
  const all = table ? refsOf(table) : REFS;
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
    CREATE TABLE version_local (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), replica TEXT NOT NULL, path TEXT NOT NULL GENERATED ALWAYS AS ('$.' || json_quote(replica)) VIRTUAL, deleting TEXT);
    CREATE TABLE row_versions (tbl TEXT NOT NULL, id TEXT NOT NULL, vv TEXT NOT NULL, PRIMARY KEY (tbl, id)) WITHOUT ROWID;
    CREATE TABLE deletion_record (tbl TEXT NOT NULL, id TEXT NOT NULL, with_project TEXT, PRIMARY KEY (tbl, id)) WITHOUT ROWID;
    CREATE TABLE cleared_refs (tbl TEXT NOT NULL, id TEXT NOT NULL, col TEXT NOT NULL, value TEXT NOT NULL, at TEXT, PRIMARY KEY (tbl, id, col)) WITHOUT ROWID;
    INSERT INTO version_local (singleton, replica) VALUES (1, '${newAuthor()}')`);
  for (const table of VERSIONED) {
    const columns = [
      ...contentColumns(table),
      ...(table === "knowledge" ? ["status_overridden"] : []),
      ...(wrong.has("a write time is content") ? ["updated_at"] : []),
    ].filter((c) => c !== "updated_at" || table !== "session_decisions");
    db.exec(`INSERT INTO row_versions SELECT '${table}', id, json_object(${REPLICA}, 1) FROM ${table};
      CREATE TRIGGER trg_version_${table}_insert AFTER INSERT ON ${table} BEGIN
        INSERT OR REPLACE INTO row_versions VALUES ('${table}', NEW.id, json_object(${REPLICA}, 1)); END;
      CREATE TRIGGER trg_version_${table}_update AFTER UPDATE OF ${columns.join(", ")} ON ${table}
        WHEN ${table === "session_decisions" ? changedSql(table).replace("\n OR NEW.updated_at IS NOT OLD.updated_at", "") : changedSql(table)} BEGIN
        UPDATE row_versions SET vv = ${ALLOCATE} WHERE tbl = '${table}' AND id = NEW.id; END;
      CREATE TRIGGER trg_version_${table}_delete AFTER DELETE ON ${table} BEGIN
        DELETE FROM row_versions WHERE tbl = '${table}' AND id = OLD.id; END;`);
  }
  for (const table of RECORDED)
    if (!(wrong.has("reports are not recorded") && table === "report_summaries"))
      db.exec(
        `CREATE TRIGGER trg_deleted_${table} AFTER DELETE ON ${table} BEGIN INSERT OR ${wrong.has("the first deletion record stays") ? "IGNORE" : "REPLACE"} INTO deletion_record VALUES ('${table}', OLD.id, (SELECT deleting FROM version_local)); END`,
      );
  for (const ref of refs()) {
    const { table, column } = ref;
    db.exec(`CREATE TRIGGER trg_ref_gone_${table}_${column} AFTER DELETE ON ${table} BEGIN
        DELETE FROM cleared_refs WHERE tbl = '${table}' AND id = OLD.id AND col = '${column}'; END;
      CREATE TRIGGER trg_ref_set_${table}_${column} AFTER UPDATE OF ${column} ON ${table} WHEN NEW.${column} IS NOT NULL AND NEW.${column} IS NOT ${recordSql(table, column)} BEGIN
        DELETE FROM cleared_refs WHERE tbl = '${table}' AND id = NEW.id AND col = '${column}'; END;`);
    // 人改寫這一列的內容而引用是空的，就是人說「沒有」：舊的紀錄不能再當它的值。
    if (
      !WRITE_ONCE.has(nameOf(ref)) &&
      nameOf(ref) !== CURSOR &&
      !ref.second &&
      !asRuled.has("a record outlives the person's change")
    )
      db.exec(`CREATE TRIGGER trg_ref_said_${table}_${column} AFTER UPDATE OF ${columnsOf(table, "content", "state").join(", ")} ON ${table} WHEN NEW.${column} IS NULL BEGIN
        DELETE FROM cleared_refs WHERE tbl = '${table}' AND id = NEW.id AND col = '${column}'; END`);
  }
}
export const authorOf = (db) => db.prepare("SELECT replica FROM version_local").get().replica;
/** 還原與取回走同一條：之後的編輯不能和被退掉的那些用同一個名字。 */
export function setAuthor(db, author = newAuthor()) {
  db.prepare("UPDATE version_local SET replica = ?").run(author);
}

// ---- 內容與判定
const isState = (table, column) => columnsOf(table, "state").includes(column);
export function contentOf(table, row) {
  const own =
    table === "knowledge" && row.status_overridden && !wrong.has("a flip is a version")
      ? { ...row, status: "active" }
      : row;
  return contentColumns(table).map((c) =>
    isState(table, c) && !wrong.has("a state time counts by its value") ? (own[c] ?? null) !== null : (own[c] ?? null),
  );
}
/** 建立時就定的引用，一邊沒有值（升級前清掉的、舊檔沒有的）不是不同的內容。 */
function sameContent(table, x, y) {
  return contentColumns(table).every(
    (c, i) =>
      x[i] === y[i] ||
      (WRITE_ONCE.has(`${table}.${c}`) &&
        !asRuled.has("an empty reference is another content") &&
        (x[i] === null || y[i] === null)),
  );
}
export const covers = (x, y) => Object.keys(y).every((author) => (x[author] ?? 0) >= y[author]);
export const joined = (x, y) =>
  Object.fromEntries(
    [...new Set([...Object.keys(x), ...Object.keys(y)])].sort().map((a) => [a, Math.max(x[a] ?? 0, y[a] ?? 0)]),
  );
const plusOne = (vv, author) => ({ ...vv, [author]: (vv[author] ?? 0) + 1 });
const text = (vv) => JSON.stringify(joined(vv, {}));
function decide(file, local, same) {
  if (same) return "same";
  const unknown = Object.keys(file).length === 0 || Object.keys(local).length === 0;
  if (unknown && !wrong.has("an empty vector is older")) return "unknown";
  const [up, down] = [covers(file, local), covers(local, file)];
  if (!up && !down && wrong.has("divergence applies")) return "apply";
  return up && down ? "equal" : up ? "apply" : down ? "keep" : "diverged";
}
const LISTED = new Set(["diverged", "unknown", "equal"]);
export const readVersion = (db, table, id) => {
  const row = db.prepare("SELECT vv FROM row_versions WHERE tbl = ? AND id = ?").get(table, id);
  return row && JSON.parse(row.vv);
};
const writeVersion = (db, table, id, vv) =>
  db.prepare("UPDATE row_versions SET vv = ? WHERE tbl = ? AND id = ? AND vv <> ?").run(text(vv), table, id, text(vv));
export const vectorsOf = (db) =>
  new Map(
    db
      .prepare("SELECT tbl, id, vv FROM row_versions")
      .all()
      .map(({ tbl, id, vv }) => [`${tbl} ${id}`, JSON.parse(vv)]),
  );

// ---- 引用
const entriesOf = (db, table) => db.prepare("SELECT id, col, value, at FROM cleared_refs WHERE tbl = ?").all(table);
whole.overlay = (db, table, rows) => {
  if (off.has("cleared references") || refs(table).length === 0 || rows.length === 0) return rows;
  const entries = entriesOf(db, table);
  if (entries.length === 0) return rows;
  const byRow = Map.groupBy(entries, ({ id }) => id);
  return rows.map((row) => {
    const mine = byRow.get(String(row.id));
    if (!mine) return row;
    const out = { ...row };
    for (const { col, value, at } of mine) {
      if ((row[col] ?? null) !== null) continue;
      out[col] = value;
      if (col === LAST_CONFIRMED.column) out[LAST_CONFIRMED.second] = at;
    }
    return out;
  });
};
whole.exported = (db, table, row) =>
  wrong.has("export the emptied column") ? row : whole.overlay(db, table, [row])[0];
whole.withoutRefs = (table, row) => ({
  ...row,
  ...Object.fromEntries(
    refs(table).flatMap(({ column, second }) => [column, ...(second ? [second] : [])].map((c) => [c, null])),
  ),
});
whole.writeOnce = (table, row, stored) => {
  const columns = refsOf(table)
    .filter((ref) => WRITE_ONCE.has(nameOf(ref)))
    .map(({ column }) => column);
  if (stored) for (const column of columns) row[column] ??= stored[column] ?? null;
  return columns;
};
const available = (db, { target }, id, projectId) =>
  target === "projects" || target === "agent_review_requests" || target === "knowledge"
    ? db.prepare(`SELECT 1 FROM ${target} WHERE id = ?`).get(id) !== undefined
    : db.prepare(`SELECT 1 FROM ${target} WHERE id = ? AND project_id = ?`).get(id, projectId) !== undefined;
const store = (db, table, id, column, value, at = null) =>
  off.has("cleared references") ||
  db.prepare("INSERT OR REPLACE INTO cleared_refs VALUES (?, ?, ?, ?, ?)").run(table, id, column, value, at);
const forget = (db, table, id, column) =>
  db.prepare("DELETE FROM cleared_refs WHERE tbl = ? AND id = ? AND col = ?").run(table, id, column);
/** 一列寫進欄位的樣子，和寫不進去的那些的紀錄。 */
whole.split = (table, row) => {
  const { db } = whole.import;
  const out = { ...row };
  const later = [];
  for (const { column, second, target } of refs(table)) {
    const value = row[column];
    const id = String(row.id);
    if (typeof value === "string" && !available(db, { target }, value, row.project_id)) {
      out[column] = null;
      if (second) out[second] = null;
      later.push(() => store(db, table, id, column, value, second ? row[second] : null));
    } else later.push(() => forget(db, table, id, column));
  }
  return { row: out, after: () => later.forEach((run) => run()) };
};
/** 對象回來了就放回欄位。游標只在它就是讀到的位置時放回（裁定 9）；讀到別處了，那筆紀錄就過期，直接刪。頁的游標結算之後才跑。 */
whole.putBack = (db) => {
  if (off.has("put back")) return;
  for (const { table, column, target, second } of refs())
    for (const { id, value, at } of db
      .prepare("SELECT id, value, at FROM cleared_refs WHERE tbl = ? AND col = ?")
      .all(table, column)) {
      const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
      const mayReturn =
        `${table}.${column}` !== CURSOR ||
        wrong.has("the cursor returns anywhere") ||
        row.covered_through_session_id === value;
      const stale = !mayReturn && !asRuled.has("a stale cursor record stays");
      if (!stale && !available(db, { target }, value, row.project_id)) continue;
      if (row[column] === null && mayReturn)
        db.prepare(`UPDATE ${table} SET ${column} = ?${second ? `, ${second} = ?` : ""} WHERE id = ?`).run(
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
export function blockedIds(db, tables) {
  if (off.has("deletion record")) return new Map();
  const byId = new Map(
    Object.entries(tables).map(([table, rows]) => [table, new Map(rows.map((row) => [String(row.id), row]))]),
  );
  const asked = new Map(RECORDED.map((table) => [table, new Set()]));
  const up = (table, row) => (wrong.has("own ID alone") ? [] : upOf(table, row));
  for (const [table, rows] of Object.entries(tables))
    for (const row of rows) {
      asked.get(table)?.add(String(row.id));
      for (const [target, id] of up(table, row)) asked.get(target)?.add(id);
    }
  const still =
    asRuled.has("take back every row of the file") || trial.has("take back forgets what went with it")
      ? ""
      : "WHERE r.with_project IS NULL OR EXISTS (SELECT 1 FROM deletion_record p WHERE p.tbl = 'projects' AND p.id = r.with_project)";
  const named = new Map(
    [...asked].map(([table, ids]) => [
      table,
      new Set(
        db
          .prepare(
            `SELECT r.id FROM json_each(?) ids CROSS JOIN deletion_record r ON r.tbl = ? AND r.id = ids.value ${still}`,
          )
          .all(JSON.stringify([...ids]), table)
          .map(({ id }) => id),
      ),
    ]),
  );
  const memo = new Map();
  const blocked = (table, id, row = byId.get(table)?.get(id)) => {
    const key = `${table} ${id}`;
    if (!memo.has(key)) {
      memo.set(key, false);
      memo.set(
        key,
        (named.get(table)?.has(id) ?? false) ||
          (row !== undefined && up(table, row).some(([target, parent]) => blocked(target, parent))),
      );
    }
    return memo.get(key);
  };
  return new Map(
    Object.entries(tables).map(([table, rows]) => [
      table,
      new Set(rows.map((row) => String(row.id)).filter((id) => blocked(table, id))),
    ]),
  );
}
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
/** 取回：專案移出紀錄，跟著它刪掉的就都不再擋；單獨刪掉的還擋著。裁定的字面是移出這個檔案裡屬於它的每一列。 */
export function takeBack(db, file, projectId) {
  const rows = [["projects", projectId]];
  if (asRuled.has("take back every row of the file"))
    for (const table of RECORDED)
      for (const row of file.bundle.tables[table] ?? [])
        if (row.project_id === projectId) rows.push([table, String(row.id)]);
  const remove = db.prepare("DELETE FROM deletion_record WHERE tbl = ? AND id = ?");
  for (const [table, id] of rows) remove.run(table, id);
  // 試做（README「還沒裁定的」）：跟著它刪的一起移出，讀取時就不必再看專案在不在紀錄裡。
  if (trial.has("take back forgets what went with it"))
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
const splitKey = (key) => [key.slice(0, key.indexOf(" ")), key.slice(key.indexOf(" ") + 1)];
/** 在計劃與寫入之間共用的狀態。`choices`：人對列出的列選「file」或「local」。 */
export function startImport(db, file, { strategy = "newer-wins", choices = new Map() } = {}) {
  const local = new Map();
  const theirs = new Map();
  const verdicts = new Map();
  const replica = authorOf(db);
  for (const table of VERSIONED) {
    const sent = file.bundle.tables[table] ?? [];
    const ids = JSON.stringify(sent.map((row) => String(row.id)));
    const rows = whole.overlay(
      db,
      table,
      db.prepare(`SELECT * FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`).all(ids),
    );
    const versions = new Map(
      db
        .prepare("SELECT id, vv FROM row_versions WHERE tbl = ? AND id IN (SELECT value FROM json_each(?))")
        .all(table, ids)
        .map(({ id, vv }) => [id, JSON.parse(vv)]),
    );
    for (const row of rows)
      local.set(keyOf(table, row.id), { content: contentOf(table, row), vv: versions.get(row.id) });
    for (const row of sent) {
      const key = keyOf(table, row.id);
      const content = contentOf(table, row);
      const vv = file.vectors?.get(key) ?? {};
      theirs.set(key, { content, vv });
      const here = local.get(key);
      verdicts.set(key, here === undefined ? "add" : decide(vv, here.vv, sameContent(table, here.content, content)));
      whole.verdicts.set(verdicts.get(key), (whole.verdicts.get(verdicts.get(key)) ?? 0) + 1);
    }
  }
  whole.import = {
    db,
    strategy,
    choices,
    local,
    theirs,
    verdicts,
    replica,
    written: new Set(),
    blocked: new Map(),
    touched: [],
  };
  return whole.import;
}
whole.order = (table, row, byTime) => {
  const { verdicts, choices, strategy } = whole.import ?? {};
  const key = keyOf(table, row.id);
  const verdict = verdicts?.get(key);
  if (verdict === undefined) return byTime;
  if (choices.has(key)) return choices.get(key) === "file" ? "newer" : "older";
  if (verdict === "same") return strategy === "newer-wins" ? (byTime ?? "older") : "older";
  return { apply: "newer", keep: "older" }[verdict];
};
whole.chosen = (table, row) => whole.import?.choices.get(keyOf(table, row.id)) === "file";
whole.newerTitle = (row, byTime) => {
  const { verdicts, choices } = whole.import;
  const key = keyOf("knowledge_pages", row.id);
  if (choices.has(key)) return choices.get(key) === "file";
  return verdicts.get(key) === "same" ? byTime : verdicts.get(key) === "apply";
};
whole.before = (db, entries) => {
  const earlier = db.prepare("SELECT supersedes_id AS id FROM knowledge WHERE id = ? AND supersedes_id IS NOT NULL");
  whole.import.touched = entries.flatMap(({ row, disposition }) =>
    disposition === "add" || disposition === "update"
      ? [String(row.id), ...(earlier.get(row.id) ? [earlier.get(row.id).id] : [])]
      : [],
  );
};
whole.wrote = (table, row) => {
  const { db, local, theirs, verdicts, choices, replica, written, strategy } = whole.import;
  const key = keyOf(table, row.id);
  const verdict = verdicts.get(key);
  if (!VERSIONED.includes(table) || verdict === undefined) return;
  written.add(key);
  const [here, sent] = [local.get(key), theirs.get(key)];
  const put = (vv) => writeVersion(db, table, String(row.id), vv);
  if (wrong.has("the file's vector is not written")) return;
  if (choices.get(key) === "file" && here) return put(plusOne(joined(here.vv, sent.vv), replica));
  const now = contentOf(
    table,
    whole.overlay(db, table, [db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(row.id)])[0],
  );
  const alike = (one) => {
    const same = sameContent(table, now, one.content);
    if (!same) whole.rewritten.push(key);
    return same || wrong.has("no comparison after the write");
  };
  if (verdict === "same") put(joined(here.vv, sent.vv));
  else if (verdict === "add" || (verdict === "apply" && strategy === "newer-wins"))
    put(alike(sent) ? sent.vv : plusOne(sent.vv, replica));
  else put(alike(here) ? here.vv : plusOne(here.vv, replica));
};
whole.sentReports = (plan) => {
  const rows = (table) =>
    plan.rows[table]
      .filter(({ disposition }) => disposition === "add" || disposition === "update")
      .map(({ row }) => row);
  whole.import.derive = {
    items: rows("knowledge").map(({ id }) => String(id)),
    reports: plan.rows.knowledge_feedback.map(({ row }) => row),
    sessions: rows("sessions").map(({ id }) => String(id)),
  };
};
/** 尾端：旗標、放回引用、推導三欄；都不配發。 */
whole.after = (db) => {
  const { touched, derive, written, choices, verdicts, local, theirs, replica } = whole.import;
  if (!off.has("flag")) settle(db, touched, wrong.has("held one step") ? "one step" : undefined);
  const items = new Set([...derive.items, ...whole.itemsOf(db, derive.sessions)]);
  // 同一件事兩台各記一筆（ID 不同）：留本機那一列，時間取較早。
  const same = db.prepare(
    "SELECT id, occurred_at AS at FROM knowledge_feedback WHERE knowledge_id = ? AND session_id = ? AND kind = ? AND id <> ?",
  );
  for (const row of derive.reports) {
    items.add(String(row.knowledge_id));
    const here = row.session_id ? same.get(row.knowledge_id, row.session_id, row.kind, row.id) : undefined;
    if (here && row.occurred_at < here.at)
      db.prepare("UPDATE knowledge_feedback SET occurred_at = ? WHERE id = ?").run(row.occurred_at, here.id);
  }
  rederive(db, items, wrong);
  for (const [key, verdict] of verdicts) {
    if (written.has(key) || !local.has(key)) continue;
    const [table, id] = splitKey(key);
    if (!readVersion(db, table, id)) continue;
    const both = joined(local.get(key).vv, theirs.get(key).vv);
    if (choices.get(key) === "local")
      writeVersion(db, table, id, wrong.has("a choice is no version") ? local.get(key).vv : plusOne(both, replica));
    else if (verdict === "same") writeVersion(db, table, id, both);
  }
};
/** 這次匯入之後要給人看的列。 */
export function listedOf({ verdicts, choices, strategy, blocked }) {
  const listed = new Map();
  for (const [key, verdict] of verdicts) {
    const [table, id] = splitKey(key);
    if (choices.has(key) || blocked.get(table)?.has(id)) continue;
    if (LISTED.has(verdict)) listed.set(key, verdict);
    else if (verdict === "apply" && strategy !== "newer-wins") listed.set(key, "newer in the file");
  }
  return listed;
}
