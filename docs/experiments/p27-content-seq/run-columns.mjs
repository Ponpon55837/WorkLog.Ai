// A.1 to A.3: the class of every column of `sessions`, what the twelve operations move, and what the stamp adds to a
// write. The same operations run on the product as it is, in a second process, so "no more than before" is measured.
import { execFileSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { load } from "./copy.mjs";
import { check, finish, table } from "./report.mjs";
import { forget } from "./report-rules.mjs";
import { VARIANT, World } from "./report-world.mjs";

const STAMPS = ["content_seq", "change_seq", "receipt_revision"];
const BASE = [
  ["A", -800, "create", "s1"],
  ["A", -799, "create", "s2"],
  ["A", -700, "export", "base"],
  ["B", -690, "import", "base"],
];
const EDIT = ["edit", "s1", "summary", "Corrected."];
/** A does something, its file reaches B; the operation measured is B's import. */
const fromA = (...operation) => ({
  before: [
    ["A", -60, ...operation],
    ["A", -50, "export", "f"],
  ],
  step: ["B", 60, "import", "f"],
});

/** `moves`: whether what s1 says changed, written from the words of the name, not from any column. */
const OPERATIONS = [
  { name: "1 本機改摘要", step: ["B", 60, ...EDIT], moves: true },
  { name: "2 只加關聯", step: ["B", 60, "link", "s1", "s2"], moves: false },
  { name: "3 只附證據", step: ["B", 60, "evidence", "s1"], moves: false },
  { name: "4 改另一筆（看 s1）", step: ["B", 60, "edit", "s2", "summary", "Corrected."], moves: false },
  { name: "5a 作廢", step: ["B", 60, "void", "s1"], moves: true },
  { name: "5b 還原", before: [["B", 50, "void", "s1"]], step: ["B", 60, "restore", "s1"], moves: true },
  { name: "6 匯入相同內容", step: ["B", 60, "import", "base"], moves: false },
  { name: "7 匯入對方改摘要", ...fromA(...EDIT), moves: true },
  { name: "8 匯入對方只加關聯", ...fromA("link", "s1", "s2"), moves: false },
  { name: "9 維護指令遮蔽", before: [["B", 50, "oldSecret", "s1"]], step: ["B", 60, "mask", "s1"], moves: true },
  {
    name: "10 同一毫秒再改",
    before: [["B", 60, "edit", "s1", "summary", "First."]],
    step: ["B", 60, ...EDIT],
    moves: true,
  },
  {
    name: "11 永久刪除後再匯入",
    before: [
      ["A", -60, "void", "s1"],
      ["A", -55, "delete", "s1"],
      ["B", -52, "export", "f"],
    ],
    step: ["A", 60, "import", "f"],
    on: "A",
    // The deletion is remembered: the file does not bring the Session back.
    moves: false,
  },
  {
    name: "11b 在沒有這筆的電腦上匯入",
    empty: true,
    before: [
      ["A", -800, "create", "s1"],
      ["A", -50, "export", "f"],
    ],
    step: ["B", 60, "import", "f"],
    moves: true,
  },
  {
    name: "12 還原整個備份",
    before: [
      ["B", 40, "backup", "k"],
      ["B", 50, "edit", "s1", "summary", "After the backup."],
    ],
    step: ["B", 60, "restoreBackup", "k"],
    // The row is put back with the value it had then.
    moves: "back",
  },
];

const COUNTERS = {
  計數器: "SELECT data_revision AS n FROM change_revisions",
  變更佇列: "SELECT COUNT(*) AS n FROM record_changes",
  搜尋標記: "SELECT COUNT(*) AS n FROM search_dirty",
  相關工作標記: "SELECT COUNT(*) AS n FROM related_work_dirty",
};

function play({ empty, before = [], step, on = "B" }, wrongStamp) {
  const world = new World({ wrongStamp });
  try {
    if (!empty) world.run(BASE);
    const atBackup = {};
    const read = () => {
      const { db } = world.computer(on);
      const names = db.prepare("SELECT name FROM pragma_table_info('sessions')").all();
      const kept = STAMPS.filter((column) => names.some(({ name }) => name === column));
      const row = db.prepare(`SELECT ${kept.join(", ")} FROM sessions WHERE id = ?`).get(world.id("s1")) ?? {};
      const counters = Object.fromEntries(
        Object.entries(COUNTERS).map(([name, sql]) => [name, db.prepare(sql).get().n]),
      );
      return { row: { ...row }, counters };
    };
    for (const each of before) {
      if (each[2] === "backup") Object.assign(atBackup, read().row);
      world.run([each]);
    }
    // What the queues hold now is emptied, so what the operation puts there is counted whole.
    for (const name of ["record_changes", "search_dirty", "related_work_dirty"])
      world.computer(on).db.exec(`DELETE FROM ${name}`);
    const was = read();
    world.run([step]);
    const is = read();
    const added = Object.fromEntries(
      Object.keys(COUNTERS).map((name) => [name, is.counters[name] - was.counters[name]]),
    );
    return { was: was.row, is: is.row, atBackup, added };
  } finally {
    world.close();
  }
}

/** One write: SQLite's own VM steps, and the pages the write-ahead log grew by. */
function writeCosts() {
  const world = new World();
  world.run([["A", -800, "create", "s1"]]);
  const { db } = world.computer("A");
  db.exec("PRAGMA wal_autocheckpoint = 0");
  const id = world.id("s1");
  const writes = {
    改摘要: "UPDATE sessions SET summary = summary || '.' WHERE id = ?",
    "只動 updated_at":
      "UPDATE sessions SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+1 second') WHERE id = ?",
    作廢: "UPDATE sessions SET voided_at = updated_at WHERE id = ? AND voided_at IS NULL",
  };
  const costs = {};
  for (const [name, sql] of Object.entries(writes)) {
    const statement = db.prepare(sql);
    if (name !== "作廢") statement.run(id);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    statement.stat("vmStep", true);
    statement.run(id);
    costs[name] = { steps: statement.stat("vmStep"), pages: db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get().log };
  }
  world.close();
  return costs;
}

const measure = () => ({
  operations: OPERATIONS.map((operation) => play(operation)),
  costs: writeCosts(),
});

if (process.argv.includes("--measure")) {
  console.log(JSON.stringify(measure()));
} else {
  const base = JSON.parse(
    execFileSync(process.execPath, ["--no-warnings", fileURLToPath(import.meta.url), "--measure"], {
      env: { ...process.env, P27_VARIANT: "base" },
      encoding: "utf8",
    }),
  );
  const mine = measure();
  await classes();
  operations(base.operations, mine.operations);
  costs(base.costs, mine.costs);
  finish();
}

async function classes() {
  const { SESSION_COLUMN_CLASSES, contentChangedSql } = await load(VARIANT, "session-content-columns.js");
  const { stampedTableSql } = await load(VARIANT, "schema-migrations.js");
  const reasons = {
    id: "鍵",
    project_id: "屬於哪個專案；移走時由「專案不在追蹤中」判定，不是這筆說的內容",
    external_session_id: "外部編號",
    idempotency_key: "重送用的鍵",
    title: "看得到的內容",
    summary: "看得到的內容",
    work_summary_json: "看得到的內容",
    status: "只有一個值，作廢另由 voided_at 表示",
    execution_status: "收尾流程的狀態，不進報告",
    completed_at: "何時完成；決定落在哪個報告期間",
    created_at: "建立後不改",
    commit_sha: "看得到的內容",
    git_branch: "看得到的內容",
    changed_files_json: "看得到的內容",
    changed_files_provenance_json: "檔案清單怎麼得來，不是清單本身",
    changed_file_changes_json: "每個檔的增刪，看得到的內容",
    verification_json: "看得到的內容",
    voided_at: "狀態；只比有沒有值，同一狀態的時間重拼不算",
    void_reason: "作廢時一起寫；狀態已由 voided_at 表示（待裁定）",
    started_at: "何時開始；用來算工時",
    updated_at: "任何寫入都動",
    changed_files_confirmed: "[] 是「沒改檔」還是「不知道」（待裁定；前份原型沒收）",
    redaction_count: "遮了幾處；被遮的文字本身已是內容",
    agent_client: "誰寫的（待裁定）",
    agent_model: "誰寫的（待裁定）",
    content_updated_at: "內容時間，由寫入端填，不是內容",
    receipt_revision: "這台資料庫的收到序號",
    walk_seq: "戳記",
    change_seq: "戳記",
    content_seq: "戳記",
    checkout: "這台電腦的工作目錄",
    request_fingerprint: "這台資料庫收過的請求",
  };
  const world = new World();
  const { db } = world.computer("A");
  const columns = db
    .prepare("PRAGMA table_info(sessions)")
    .all()
    .map(({ name }) => name);
  const names = { value: "內容比值", presence: "狀態時間", other: "非內容", local: "本機戳記" };
  const classOf = (column) => (/^(walk|change|content)_seq$/.test(column) ? "local" : SESSION_COLUMN_CLASSES[column]);
  console.log(`## A.1 sessions 的 ${columns.length} 欄\n`);
  table(
    ["欄", "類", "理由"],
    columns.map((column) => [column, names[classOf(column)], reasons[column]]),
  );
  check(
    "每欄恰有一類與一個理由",
    columns.every((column) => names[classOf(column)] && reasons[column]),
  );
  const refuses = (action) => {
    try {
      action();
      return "";
    } catch (error) {
      return error.message;
    }
  };
  const plain = columns.filter((column) => !/^(walk|change|content)_seq$/.test(column));
  const stamps = ["walk_seq", "change_seq", "content_seq"];
  const again = () =>
    stampedTableSql(db, { table: "sessions", stamps, previous: stamps, changes: [], content: SESSION_COLUMN_CLASSES });
  check("現在的欄位產得出條件", refuses(() => contentChangedSql(plain, SESSION_COLUMN_CLASSES)) === "");
  db.exec("ALTER TABLE sessions ADD COLUMN mood TEXT");
  const added = refuses(again);
  check("錯版變紅「加一欄沒分類」", added.includes("mood"), added);
  const without = Object.fromEntries(Object.entries(SESSION_COLUMN_CLASSES).filter(([name]) => name !== "title"));
  check("錯版變紅「刪掉一欄的分類」", refuses(() => contentChangedSql(plain, without)).includes("title"));
  const extra = { ...SESSION_COLUMN_CLASSES, gone: "value" };
  check("錯版變紅「分類了不存在的欄」", refuses(() => contentChangedSql(plain, extra)).includes("gone"));
  world.close();
}

function operations(base, mine) {
  console.log("\n## A.2 十二種操作（看 s1 這一列）；A.3 計數器與佇列\n");
  const says = (moved) => (moved === "back" ? "回到備份時的值" : moved ? "動" : "不動");
  const movedOf = ({ was, is, atBackup }, column) => {
    if (Object.keys(atBackup).length > 0) return is[column] === atBackup[column] ? "back" : is[column] !== was[column];
    return is[column] !== undefined && is[column] !== was[column];
  };
  const adds = ({ added }) => Object.values(added).join("／");
  table(
    [
      "操作",
      "預期",
      "content_seq",
      "change_seq",
      "receipt_revision",
      `多出（${Object.keys(COUNTERS).join("／")}）現況`,
      "欄位版",
    ],
    OPERATIONS.map(({ name, moves }, index) => [
      name,
      says(moves),
      ...STAMPS.map((column) => says(movedOf(mine[index], column))),
      adds(base[index]),
      adds(mine[index]),
    ]),
  );
  OPERATIONS.forEach(({ name, moves }, index) => {
    check(`${name}：content_seq ${says(moves)}`, movedOf(mine[index], "content_seq") === moves);
    check(`${name}：計數器與佇列和現況一樣`, adds(base[index]) === adds(mine[index]));
    for (const column of ["change_seq", "receipt_revision"])
      check(`${name}：${column} 和現況一樣動`, movedOf(base[index], column) === movedOf(mine[index], column));
  });
  const wrong = {
    "忘了 summary": forget(["summary"]),
    "忘了 voided_at": forget(["voided_at"]),
    "收 updated_at": (condition) => `${condition} OR NEW.updated_at IS NOT OLD.updated_at`,
    每次寫入都動: () => "1",
  };
  for (const [name, condition] of Object.entries(wrong)) {
    const red = OPERATIONS.filter(
      (operation) => movedOf(play(operation, condition), "content_seq") !== operation.moves,
    );
    check(`錯版變紅「${name}」`, red.length > 0, red.map((operation) => operation.name).join("；"));
  }
}

function costs(base, mine) {
  console.log("\n## A.3 一次寫入多做多少\n");
  table(
    ["寫入", "VM 步數 現況", "欄位版", "多出", "頁 現況", "欄位版"],
    Object.keys(mine).map((name) => [
      name,
      base[name].steps,
      mine[name].steps,
      mine[name].steps - base[name].steps,
      base[name].pages,
      mine[name].pages,
    ]),
  );
  for (const name of Object.keys(mine)) check(`${name}：不多寫頁`, mine[name].pages === base[name].pages);
}
