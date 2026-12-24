// B: when `receipt_revision`, `content_seq` and `change_seq` move, side by side, and what the three ways to treat the
// pages answer for one scenario each. Usage: node --no-warnings run-pages.mjs
import { check, finish, table } from "./report.mjs";
import { restart, tick } from "./machine.mjs";
import { drain, FILE, PRODUCTS, readPage, setVoid, start, summary, WRONG_IMPORT } from "./pages-world.mjs";

/** B.1: one row, one write at a time; `=` is the value of the row's own write. */
{
  const WRITES = {
    只改摘要: (m, id) => summary(m, id, "Another fictional summary."),
    改標題: (m, id) => (tick(), m.store.updateSessionTitle({ sessionId: id, title: "Another title" })),
    改改動檔案: (m, id) => m.confirmFiles(id, [FILE, "src/hive/queen.ts"]),
    作廢: (m, id) => setVoid(m, id, true),
    還原: (m, id) => setVoid(m, id, false),
  };
  const m = start(PRODUCTS.丙);
  const id = m.session({ files: [FILE] });
  const read = () =>
    m.db
      .prepare(
        "SELECT receipt_revision AS receipt, content_seq AS content, change_seq AS change FROM sessions WHERE id = ?",
      )
      .get(id);
  let was = read();
  const rows = [["新增", was.receipt, was.content, was.change]];
  let onlyOneSeries = was.receipt === was.change && was.content === was.change;
  let implied = true;
  for (const [name, write] of Object.entries(WRITES)) {
    write(m, id);
    const now = read();
    rows.push([name, ...["receipt", "content", "change"].map((key) => (now[key] === was[key] ? "不動" : now[key]))]);
    if (now.receipt !== was.receipt) {
      onlyOneSeries &&= now.receipt === now.content;
      implied &&= now.content !== was.content;
    }
    was = now;
  }
  console.log("## 三個戳記何時動（同一列、欄位版）\n");
  table(["寫入", "receipt_revision", "content_seq", "change_seq"], rows);
  check(
    "receipt_revision 動的時候，值等於同一句寫入的 content_seq：兩者本來就是同一個計數器（data_revision）",
    onlyOneSeries,
  );
  check("receipt_revision 動，content_seq 一定也動", implied);
  m.close();
}

/** A page of B cites `source`; the last read of B says which cited sources changed. `truth` is what a reader must be told. */
const setUp = (product) => {
  const m = start(product);
  const source = m.session({ files: [FILE] });
  m.session();
  return { m, source };
};
const SCENARIOS = [
  {
    name: "沒有事，另有不相干的寫入",
    truth: false,
    run({ m, source }) {
      m.writePage([source]);
      summary(m, m.session(), "Unrelated.");
    },
  },
  {
    name: "本機在存檔後改摘要",
    truth: true,
    run({ m, source }) {
      m.writePage([source]);
      summary(m, source, "Changed here.");
    },
  },
  {
    name: "A 改摘要（較早），B 讀取存檔後才匯入",
    truth: true,
    run({ m, source }) {
      const other = m.copy();
      summary(other, source, "Changed on A.");
      m.writePage([source]);
      m.import(other.file());
      other.close();
    },
  },
  {
    name: "同上，A 改的是改動檔案",
    truth: true,
    run({ m, source }) {
      const other = m.copy();
      other.confirmFiles(source, [FILE, "src/hive/queen.ts"]);
      m.writePage([source]);
      m.import(other.file());
      other.close();
    },
  },
  {
    name: "A 改摘要，B 匯入之後才讀取存檔",
    truth: false,
    run({ m, source }) {
      const other = m.copy();
      summary(other, source, "Changed on A.");
      m.import(other.file());
      m.writePage([source]);
      other.close();
    },
  },
  {
    name: "A 改摘要後在 A 寫頁，頁和紀錄一起匯入 B",
    truth: false,
    run({ m, source }) {
      const other = m.copy();
      summary(other, source, "Changed on A.");
      other.writePage([source]);
      m.import(other.file());
      other.close();
    },
  },
  {
    name: "A 寫頁；C 較早改過摘要，之後才匯入 B",
    truth: true,
    run({ m, source }) {
      const [writer, editor] = [m.copy(), m.copy()];
      summary(editor, source, "Changed on C.");
      writer.writePage([source]);
      m.import(writer.file());
      m.import(editor.file());
      writer.close();
      editor.close();
    },
  },
  {
    name: "B 匯入後 Agent 再讀並存檔，再讀一次",
    truth: false,
    run({ m, source }) {
      const other = m.copy();
      summary(other, source, "Changed on A.");
      m.writePage([source]);
      m.import(other.file());
      m.writePage([source]);
      other.close();
    },
  },
  {
    name: "改了摘要，再有 80 筆較晚收到的相關紀錄，讀取被截斷後存檔",
    truth: false,
    run({ m, source }) {
      m.writePage([source]);
      const other = m.copy();
      for (let index = 0; index < 80; index += 1)
        other.session({ files: [FILE], at: new Date(Date.UTC(2030, 0, 1, 7, 0, index)).toISOString() });
      m.import(other.file());
      summary(m, source, "Changed here.");
      m.writePage([source]);
      other.close();
    },
  },
];
console.log("\n## 來源改了沒有（Agent 讀頁時的 source_updated_after_save）\n");
const answers = {};
const products = { ...PRODUCTS, "錯版：乙沒改匯入的 w′": WRONG_IMPORT };
const rows = SCENARIOS.map(({ name, truth, run }) => {
  let same;
  const slots = [];
  const cells = Object.entries(products).map(([label, product]) => {
    restart();
    const world = setUp(product);
    run(world);
    const { changed, waiting, stored } = readPage(world.m);
    const seen = [...drain(world.m, [world.source])].sort();
    const progress = JSON.stringify([stored, seen]);
    if (label === "現況") same = progress;
    else if (progress !== same) (answers.progress ??= []).push(`${name}／${label}`);
    slots.push(`${label} ${waiting.length}`);
    world.m.close();
    const said = changed.includes(world.source);
    (answers[label] ??= []).push({ name, wrong: said !== truth, said });
    return `${said ? "改了" : "沒改"}${said === truth ? "" : truth ? " ✗漏" : " ✗誤"}`;
  });
  if (name.includes("截斷")) console.log(`最後一次讀取列出的待讀筆數：${slots.join("、")}；讀完後看過的都一樣多\n`);
  return [name, truth ? "改了" : "沒改", ...cells];
});
table(["情境", "真值", ...Object.keys(products)], rows);
const wrongOf = (label) => answers[label].filter(({ wrong }) => wrong).map(({ name }) => name);
check(
  "每個情境的位置、審閱進度、讀到完看過的紀錄，每一種做法都相同（沒有倒退，沒有跳過）",
  !answers.progress,
  answers.progress?.join("；"),
);
for (const label of Object.keys(products))
  console.log(`     ${label}：${wrongOf(label).length} 格不對 ${wrongOf(label).join("；")}`);
check("現況與丙一樣", JSON.stringify(answers.現況) === JSON.stringify(answers.丙));
check("現況漏掉「讀取之後才匯入的較早修改」", wrongOf("現況").length > 0);
check("甲全對", wrongOf("甲").length === 0);
check(
  "乙沒有漏",
  answers.乙.every(({ wrong, said }) => !wrong || said),
);
check("錯版變紅：乙沒改匯入的 w′ 比乙多錯", wrongOf("錯版：乙沒改匯入的 w′").length > wrongOf("乙").length);
finish();
