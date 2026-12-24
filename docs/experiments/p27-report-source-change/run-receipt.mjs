// B: what this computer already has that could say "in what order did it arrive here", each value read before and after one
// operation of the product. `moves` is written by hand; the run compares.
import { check, finish, table } from "./report.mjs";
import { SETUP } from "./scenarios.mjs";
import { World } from "./world.mjs";

const ROW = ["walk_seq", "change_seq", "receipt_revision", "content_updated_at", "updated_at", "rowid"];
const SHOWN = ["data_revision", ...ROW, "import_audits", "content_seq"];

function read({ db }, id) {
  const one = (sql, ...values) => db.prepare(sql).get(...values);
  return {
    data_revision: one("SELECT data_revision AS n FROM change_revisions").n,
    ...one(`SELECT ${ROW.join(", ")} FROM sessions WHERE id = ?`, id),
    import_audits: one("SELECT COUNT(*) AS n FROM project_data_import_audits").n,
    content_seq: one("SELECT seq FROM p27_content_seq WHERE session_id = ?", id)?.seq,
  };
}

const arriving = (...operation) => [
  ["A", -60, ...operation],
  ["A", -50, "export", "f"],
];
const VOIDED = [["B", -40, "void", "s1"]];
const D = "data_revision";
const OPERATIONS = [
  {
    name: "本機改摘要",
    last: ["edit", "s1", "summary", "x."],
    moves: [D, "change_seq", "content_updated_at", "updated_at", "content_seq"],
  },
  {
    name: "本機改檔案清單",
    last: ["edit", "s1", "files", ["src/x.ts"]],
    moves: [D, "change_seq", "receipt_revision", "content_updated_at", "updated_at", "content_seq"],
  },
  { name: "只加關聯", last: ["link", "s1", "s2"], moves: [D, "change_seq", "updated_at"] },
  { name: "只附證據", last: ["evidence", "s1"], moves: [D, "change_seq", "updated_at"] },
  { name: "改另一筆 Session", last: ["edit", "s2", "summary", "x."], moves: [D] },
  { name: "作廢", last: ["void", "s1"], moves: [D, "change_seq", "content_updated_at", "updated_at", "content_seq"] },
  {
    name: "還原",
    before: VOIDED,
    last: ["restore", "s1"],
    moves: [D, "change_seq", "receipt_revision", "content_updated_at", "updated_at", "content_seq"],
  },
  { name: "匯入相同內容", last: ["import", "base"], moves: ["import_audits"] },
  {
    name: "匯入：對方改了摘要",
    before: arriving("edit", "s1", "summary", "x."),
    last: ["import", "f"],
    moves: [D, "change_seq", "content_updated_at", "updated_at", "import_audits", "content_seq"],
  },
  {
    name: "匯入：對方改了檔案清單",
    before: arriving("edit", "s1", "files", ["src/x.ts"]),
    last: ["import", "f"],
    moves: [D, "change_seq", "receipt_revision", "content_updated_at", "updated_at", "import_audits", "content_seq"],
  },
  {
    name: "匯入：對方只加關聯",
    before: arriving("link", "s1", "s2"),
    last: ["import", "f"],
    moves: [D, "change_seq", "updated_at", "import_audits"],
  },
  {
    name: "匯入：對方作廢",
    before: arriving("void", "s1"),
    last: ["import", "f"],
    moves: [D, "change_seq", "content_updated_at", "updated_at", "import_audits", "content_seq"],
  },
];

const rows = OPERATIONS.map(({ name, before = [], last, moves }) => {
  const world = new World();
  try {
    world.run([...SETUP, ...before]);
    const was = read(world.computer("B"), world.id("s1"));
    world.run([["B", 60, ...last]]);
    const now = read(world.computer("B"), world.id("s1"));
    return { name, expected: moves, moved: SHOWN.filter((key) => now[key] !== was[key]), was, now };
  } finally {
    world.close();
  }
});
console.log("s1 的值在操作之後有沒有變（● 變了）。`content_seq` 是這個實驗的原型，不在產品裡。\n");
table(
  ["操作", ...SHOWN],
  rows.map(({ name, moved }) => [name, ...SHOWN.map((key) => (moved.includes(key) ? "●" : ""))]),
);
for (const { name, expected, moved } of rows)
  check(name, [...expected].sort().join() === [...moved].sort().join(), moved.join(" "));

console.log("\n## 匯出與匯入之後\n");
const world = new World();
world.run([...SETUP.slice(0, 3), ["A", -760, "edit", "s1", "summary", "x."], ...SETUP.slice(3)]);
const id = world.id("s1");
const [a, b] = ["A", "B"].map((name) => read(world.computer(name), id));
const bundle = world.computer("A").store.exportProjectData({ type: "project", projectId: world.projectId });
const exported = new Set(Object.keys(bundle.tables.sessions[0]));
table(
  ["值", "在匯出檔裡", "A", "匯入後的 B"],
  ROW.map((key) => [key, exported.has(key) ? "是" : "否", a[key], b[key]]),
);
for (const key of ["walk_seq", "change_seq", "receipt_revision", "rowid"])
  check(`${key} 不隨檔案走`, !exported.has(key));
for (const key of ["content_updated_at", "updated_at"])
  check(`${key} 原樣帶到 B`, exported.has(key) && a[key] === b[key]);
const audits = world.computer("B").db.prepare("SELECT * FROM project_data_import_audits").all();
console.log(`\n匯入紀錄的欄位：${Object.keys(audits[0]).join(", ")}（只有筆數，沒有哪一筆 Session）`);
check("匯入紀錄說不出是哪一筆", !JSON.stringify(audits).includes(id));
world.close();

console.log("\n## 錯版：把不成立的說法當成規則\n");
const holds = (column, says) => rows.every(({ moved }) => moved.includes(column) === says(moved));
const content = (moved) => moved.includes("content_seq");
check("錯版變紅「receipt_revision 變 ⟺ 內容變」", !holds("receipt_revision", content));
check("錯版變紅「change_seq 變 ⟺ 內容變」", !holds("change_seq", content));
check("錯版變紅「data_revision 變 ⟺ 這筆內容變」", !holds("data_revision", content));
check("錯版變紅「有匯入紀錄 ⟺ 內容變」", !holds("import_audits", content));
check("content_updated_at 有變 ⟺ 內容變（只看有沒有變，不看先後）", holds("content_updated_at", content));
finish();
