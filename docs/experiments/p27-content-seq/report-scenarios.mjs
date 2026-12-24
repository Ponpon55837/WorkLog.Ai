// Copied (only the line breaks differ) from docs/experiments/p27-report-source-change/scenarios.mjs at
// 81663446aba2d3f872d041a05bdcfabf3c58ad40.
//
// The table of situations. `changed` is written by hand from the words of the title and must agree with what `History`
// derives from the operations. Every scenario starts the same way: A writes s1, s2 and s3, B receives them, and the
// report is read on B at minute 0 (T) and saved five minutes later. Steps are `[computer, true minute, operation, ...]`.
const SOURCES = ["s1", "s2", "s3"];
const DAY = 24 * 60;
export const SETUP = [
  ...SOURCES.map((source, index) => ["A", -800 + index, "create", source]),
  ["A", -700, "export", "base"],
  ["B", -690, "import", "base"],
];
const READ = [
  ["B", 0, "start", "r"],
  ["B", 5, "save", "r"],
];
const EDIT = ["edit", "s1", "summary", "Corrected."];
/** A changes something before T, B receives it after the report. */
const arrives = (...operation) => [
  ["A", -60, ...operation],
  ["A", -50, "export", "f"],
  ...READ,
  ["B", 60, "import", "f"],
];

export const SCENARIOS = [
  { id: "01", title: "什麼都沒發生", changed: [], steps: READ },
  { id: "02a", title: "T 前在 A 改摘要，T 後匯入", changed: ["s1"], steps: arrives(...EDIT) },
  {
    id: "02b",
    title: "T 前在 A 把驗證改為失敗，T 後匯入",
    changed: ["s1"],
    steps: arrives("edit", "s1", "verification", "failed"),
  },
  {
    id: "02c",
    title: "T 前在 A 改檔案清單，T 後匯入",
    changed: ["s1"],
    steps: arrives("edit", "s1", "files", ["src/other.ts"]),
  },
  { id: "03", title: "T 後在本機改", changed: ["s1"], steps: [...READ, ["B", 60, ...EDIT]] },
  {
    id: "04",
    title: "T 後改了又改回",
    changed: [],
    steps: [...READ, ["B", 60, ...EDIT], ["B", 70, "edit", "s1", "summary", "Summary s1."]],
  },
  { id: "05a", title: "T 後只加關聯", changed: [], steps: [...READ, ["B", 60, "link", "s1", "s2"]] },
  { id: "05b", title: "T 後只附證據", changed: [], steps: [...READ, ["B", 60, "evidence", "s1"]] },
  { id: "05c", title: "T 前在 A 只加關聯，T 後匯入", changed: [], steps: arrives("link", "s1", "s2") },
  { id: "06", title: "T 後作廢", changed: ["s1"], steps: [...READ, ["B", 60, "void", "s1"]] },
  {
    id: "07",
    title: "T 後作廢再還原",
    changed: [],
    steps: [...READ, ["B", 60, "void", "s1"], ["B", 70, "restore", "s1"]],
  },
  { id: "08", title: "T 前在 A 作廢，T 後匯入", changed: ["s1"], steps: arrives("void", "s1") },
  { id: "09", title: "T 後匯入相同內容", changed: [], steps: [...READ, ["B", 60, "import", "base"]] },
  {
    id: "10",
    title: "T 後永久刪除",
    changed: ["s1"],
    steps: [...READ, ["B", 60, "void", "s1"], ["B", 70, "delete", "s1"]],
  },
  {
    id: "11a",
    title: "報告由匯入而來，來源內容相同",
    changed: [],
    steps: [
      ["A", 0, "start", "r"],
      ["A", 5, "save", "r"],
      ["A", 50, "export", "f"],
      ["B", 60, "import", "f"],
    ],
  },
  {
    id: "11b",
    title: "報告由匯入而來，這台在 T 前另改過來源",
    changed: ["s1"],
    steps: [
      ["B", -60, ...EDIT],
      ["A", 0, "start", "r"],
      ["A", 5, "save", "r"],
      ["A", 50, "export", "f"],
      ["B", 60, "import", "f"],
    ],
  },
  {
    id: "11c",
    title: "報告由匯入而來，之後在這台改來源",
    changed: ["s1"],
    steps: [
      ["A", 0, "start", "r"],
      ["A", 5, "save", "r"],
      ["A", 50, "export", "f"],
      ["B", 60, "import", "f"],
      ["B", 70, ...EDIT],
    ],
  },
  {
    id: "12a",
    title: "A 快一天：T 前改且 T 前匯入，報告看過",
    changed: [],
    clocks: { A: DAY },
    base: DAY * 2,
    steps: [["A", -60, ...EDIT], ["A", -50, "export", "f"], ["B", -40, "import", "f"], ...READ],
  },
  {
    id: "12b",
    title: "A 慢一天：T 後改，T 後匯入",
    changed: ["s1"],
    clocks: { A: -DAY },
    // The import takes the later clock, so what B holds must be older than A's slow clock.
    base: DAY * 2,
    steps: [...READ, ["A", 30, ...EDIT], ["A", 40, "export", "f"], ["B", 60, "import", "f"]],
  },
  {
    id: "12c",
    title: "本機時鐘在 T 後調慢一天，再改",
    changed: ["s1"],
    steps: [...READ, ["B", 60 - DAY, ...EDIT]],
  },
  {
    id: "13a",
    title: "讀完後的同一毫秒改",
    changed: ["s1"],
    steps: [
      ["B", 0, "start", "r"],
      ["B", 0, ...EDIT],
      ["B", 5, "save", "r"],
    ],
  },
  { id: "13b", title: "讀之前的同一毫秒改", changed: [], steps: [["B", 0, ...EDIT], ...READ] },
  {
    id: "13c",
    title: "讀之前與之後在同一毫秒各改一次",
    changed: ["s1"],
    steps: [
      ["B", 0, "edit", "s1", "summary", "First."],
      ["B", 0, "start", "r"],
      ["B", 0, ...EDIT],
      ["B", 5, "save", "r"],
    ],
  },
  {
    id: "14",
    title: "T 後匯入讓來源退回較舊的內容",
    changed: ["s1"],
    // The import takes the whole record by its last write: A's link is later than B's correction, A's text is older.
    steps: [
      ["B", -60, ...EDIT],
      ["A", -40, "link", "s1", "s2"],
      ["A", -30, "export", "f"],
      ...READ,
      ["B", 60, "import", "f"],
    ],
  },
  {
    id: "15",
    title: "開始後、讀到那一頁之前改（報告看的是新內容）",
    changed: [],
    steps: [
      ["B", 0, "start", "r", 1],
      ["B", 1, "edit", "s1", "summary", "Corrected."],
      ["B", 2, "page", "r"],
      ["B", 5, "save", "r"],
    ],
  },
  {
    id: "16",
    title: "讀完後、存檔前改",
    changed: ["s1"],
    steps: [
      ["B", 0, "start", "r"],
      ["B", 2, ...EDIT],
      ["B", 5, "save", "r"],
    ],
  },
  {
    id: "17",
    title: "T 後以維護指令遮蔽舊的機密文字",
    changed: ["s1"],
    steps: [["B", -60, "oldSecret", "s1"], ...READ, ["B", 60, "mask", "s1"]],
  },
  {
    id: "18a",
    title: "升級前的舊報告，T 前改 T 後匯入",
    changed: ["s1"],
    steps: [...arrives(...EDIT), ["B", 70, "forget", "r"]],
  },
  {
    id: "18b",
    title: "升級前的舊報告，T 後在本機改",
    changed: ["s1"],
    steps: [...READ, ["B", 60, ...EDIT], ["B", 70, "forget", "r"]],
  },
  { id: "18c", title: "升級前的舊報告，什麼都沒發生", changed: [], steps: [...READ, ["B", 70, "forget", "r"]] },
];

export const stepsOf = ({ steps, base = 0 }) => [
  ...SETUP.map(([on, at, ...rest]) => [on, at - base, ...rest]),
  ...steps,
];
