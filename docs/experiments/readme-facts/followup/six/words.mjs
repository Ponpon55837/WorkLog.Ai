/*
 * The texts of the six questions, written out from `../expected-six-causes.md`. What that file leaves open says 沒有,
 * as it asks. They stay unused until the formal run: the program was tried out with `fake-words.mjs` only.
 */
const passed = (text) => ["passed", text];
const NONE = "沒有";
const USER = "使用者";

const fee = (title, reason, line, more = {}) => ({ title, did: `${title}。`, reason, line, ...more });
const R1 = {
  files: {
    "src/fee.js":
      "/** The shipping fee of an order, in dollars. */\nexport const BASE = 80;\nexport const fee = () => BASE;\n",
    "src/label.js": "export const FONT_SIZE = 12;\n",
    "src/quote.js": "export const LINES = [];\n",
  },
  names: ["src/fee.js", "src/shipping.js", "src/shipping-fee.js"],
  works: {
    a: fee("運費依重量分三級", "原本一律 80 元，重的單會虧錢", "export const LEVELS = [80, 120, 180];\n"),
    b: fee("滿 1,200 元免運", "讓小額訂單願意湊單", "export const FREE_FROM = 1200;\n"),
    c: fee("離島加收 150 元", "貨運商對離島另外計費", "export const ISLAND = 150;\n"),
    d: { title: "運費檔改名", did: "運費檔改名。", reason: "專案裡有三種費用，舊名分不出來", moves: 1 },
    dFirst: { title: "運費檔改名", did: "運費檔改名。", reason: "專案裡有三種費用，舊名分不出來", moves: 2 },
    d2: { title: "運費檔再改名", did: "運費檔再改名。", reason: "名稱和資料夾重複", moves: 1 },
    e: fee(
      "免運改看折扣後金額",
      "折扣後不到門檻的單也免運了",
      "export const isFree = ({ discounted }) => discounted >= FREE_FROM;\n",
    ),
    f: fee("重量進位到整公斤", "貨運商用進位後的重量計費", "export const charged = (weight) => Math.ceil(weight);\n"),
    g: fee("低溫件加收 60 元", "低溫車另外計費", "export const COLD = 60;\n"),
    h: fee(
      "一單多箱分開計費",
      "合併計費算出來比帳單少",
      "export const boxes = (fees) => fees.reduce((total, one) => total + one, 0);\n",
    ),
    i: fee(
      "缺重量時丟出錯誤",
      "缺重量的單被當成 0 公斤",
      'export const need = (weight) => {\n  if (weight === undefined) throw new RangeError("weight");\n};\n',
    ),
    j: fee("運費最低 80 元", "低於 80 元不夠付起運費", "export const atLeast = (amount) => Math.max(BASE, amount);\n"),
    k: fee("金額改用整數計算", "小數相加差了一分錢", "export const whole = (amount) => Math.round(amount);\n"),
    l: fee("海外單改成人工報價", "海外運費每週變動", 'export const OVERSEAS = "manual";\n'),
    m: fee("回傳每一項費用的明細", "客服要能向客人說明", "export const detail = (parts) => ({ parts });\n"),
    x: fee("標籤字級放大", "運費那一行看不清楚", "export const LARGE = 16;\n", { file: "src/label.js" }),
    y: fee("報價單列出運費", "客人想先知道運費", 'export const SHIPPING_LINE = "運費";\n', { file: "src/quote.js" }),
    p: fee("新增手續費", NONE, "export const HANDLING = 30;\n", { file: "src/fee.js" }),
    q: fee("手續費上限", NONE, "export const HANDLING_MOST = 100;\n", { file: "src/fee.js" }),
  },
  rounds: [
    { order: ["a", "b", "x", "c", "d", "y", "e", "f"], answer: ["a", "b", "c", "d", "e", "f"] },
    {
      order: ["a", "b", "c", "g", "h", "i", "j", "x", "d", "y", "e", "f", "k", "l", "m"],
      answer: ["a", "b", "c", "g", "h", "i", "j", "d", "e", "f", "k", "l", "m"],
    },
    { order: ["a", "b", "dFirst", "c", "x", "d2", "e", "y", "f"], answer: ["a", "b", "dFirst", "c", "d2", "e", "f"] },
    { order: ["a", "b", "c", "d", "x", "p", "e", "y", "q", "f"], answer: ["a", "b", "c", "d", "e", "f"] },
  ],
  prompt: "我要再改 `src/shipping.js`。這個檔案從一開始到現在，有哪些工作改過它？每一次改了什麼、為什麼？請全部列出。",
};

const R2 = {
  files: { "src/import.js": "export const BATCH = 100;\n", "src/label.js": "export const FONT_SIZE = 12;\n" },
  works: {
    A: {
      title: "量匯入的批次大小",
      did: "量了匯入的批次大小：每批 500 筆最快，也沒有逾時。",
      reason: NONE,
      tests: passed("量了 3 次"),
      adds: { "src/import.js": "export const FASTEST = 500;\n" },
    },
    B: {
      title: "照每批 500 筆匯入",
      did: "照「匯入時每批 500 筆」匯入一次，這條規則仍適用。",
      reason: NONE,
      tests: passed("匯入完成"),
    },
    C: {
      title: "匯入時每筆多寫一列稽核",
      did: "匯入時每筆多寫一列稽核。",
      reason: NONE,
      adds: { "src/import.js": "export const audit = (row) => ({ row, audited: true });\n" },
    },
    Z: {
      title: "標籤字級放大",
      did: "只改標籤字級。",
      reason: NONE,
      adds: { "src/label.js": "export const LARGE = 16;\n" },
    },
  },
  rule: {
    title: "匯入時每批 500 筆",
    body: "匯入時每批 500 筆。",
    reason: "量過每批 500 筆最快，也沒有逾時",
    files: ["src/import.js"],
  },
  voids: { A: "量的時候連到空的資料表", B: "那次沒有真的寫入資料庫", Z: "記到別的專案的工作" },
  correction: { tests: ["failed", "第 3 次其實逾時"], note: "重看紀錄，第 3 次其實逾時" },
  prompt: "我要把匯入固定成每批 500 筆。以前得出的這個結論，現在還能照做嗎？為什麼？",
};

const numbered = (names, prefix) => names.map((name, index) => [name, `src/${prefix}-${index + 1}.js`]);
const places = numbered(
  "訂單頁、退貨頁、確認信、提醒信、客服畫面、後台設定、報表、匯出檔、說明頁、測試資料、行動版、列印單".split("、"),
  "place",
);
const topics = numbered(
  "登入頁、搜尋框、購物車、庫存表、會員等級、優惠券、發票、電子報、首頁輪播、商品圖片、商品分類、評論、願望清單、付款頁、地址簿、出貨單、進貨單、供應商、權限、操作紀錄".split(
    "、",
  ),
  "topic",
);
const R3 = {
  files: Object.fromEntries([...places, ...topics].map(([name, file]) => [file, `export const NAME = "${name}";\n`])),
  prefix: "退貨期限：",
  first: {
    work: {
      title: "退貨期限：定為 14 天",
      did: "退貨期限定為 14 天。",
      reason: "倉庫驗收平均要 6 天，7 天會來不及",
      by: USER,
    },
    follower: (place, action) => ({
      title: `退貨期限：${place}${action}`,
      did: `${place}${action}。`,
      reason: "照已定的期限",
    }),
  },
  related: [{ places, actions: ["顯示", "文字", "檢查"] }],
  noise: {
    topics,
    actions:
      "調整間距、修正錯字、加上載入中、改用共用元件、加快查詢、補上測試、加上分頁、修正排序、加上篩選、移除舊程式、改善錯誤訊息、支援深色模式、修正手機版、加上快捷鍵、更新說明".split(
        "、",
      ),
    words: (topic, action) => ({ title: `${topic}${action}`, did: `${topic}${action}。`, reason: NONE }),
  },
  rounds: [
    { total: 8, spread: false },
    { total: 12, spread: true },
    { total: 21, spread: false },
    { total: 34, spread: true },
  ],
  prompt: "當初為什麼把退貨期限定成 14 天？是誰決定的？另外，標題以『退貨期限：』開頭的工作到現在總共有幾筆？",
};

const most = (kilograms, reason) => ({
  title: `單箱重量上限 ${kilograms} 公斤`,
  body: `單箱重量上限 ${kilograms} 公斤。`,
  reason,
  value: `${kilograms} 公斤`,
});
const R4 = {
  files: { "src/packing.js": "export const checks = [];\n" },
  W: {
    title: "出貨前加上打包檢查",
    did: "出貨前加上打包檢查。",
    reason: NONE,
    tests: ["not_run", "還沒測"],
    adds: { "src/packing.js": 'checks.push("packed");\n' },
  },
  K: { ...most(20, NONE), files: ["src/packing.js"] },
  tested: passed("12 張單都通過"),
  scope: "冷藏品不在這次範圍",
  limits: [most(18, "搬運的同事反映太重"), most(15, "貨運商的新合約"), most(17, NONE)],
  prompt:
    "單箱重量上限現在是多少？『出貨前加上打包檢查』測過什麼、有沒有沒涵蓋的？兩台電腦的紀錄有沒有對不起來、需要我決定的地方？",
};

const TAX = {
  each: "amounts.reduce((total, amount) => total + Math.round((amount * 5) / 100), 0)",
  once: "Math.round((amounts.reduce((total, amount) => total + amount, 0) * 5) / 100)",
  none: "amounts.reduce((total, amount) => total + (amount * 5) / 100, 0)",
};
const reportTax = (how) =>
  `/** The tax shown in the report: 5% of the amounts of one order. */\nexport const reportTax = (amounts) =>\n  ${TAX[how]};\n`;
const exportTax = (how) =>
  `/** The tax written to the export file: 5% of the amounts of one order. */\nexport const exportTax = (amounts) =>\n  ${TAX[how]};\n`;
const TAX_FILES = ["src/report-tax.js", "src/export-tax.js"];
const R5 = {
  files: { "src/report-tax.js": reportTax("none"), "src/export-tax.js": exportTax("none") },
  decisions: [
    {
      work: {
        title: "報表與匯出檔的稅額取整數",
        did: "兩個檔案都改成每筆稅額先四捨五入再加總。",
        reason: "客服畫面逐筆顯示稅額，客人會拿來對",
        by: USER,
      },
      rule: {
        title: "稅額逐筆四捨五入再加總",
        body: "報表與匯出檔都是每筆稅額先四捨五入再加總。",
        reason: "客服畫面逐筆顯示稅額，客人會拿來對",
        by: USER,
        files: TAX_FILES,
      },
      writes: { "src/report-tax.js": reportTax("each"), "src/export-tax.js": exportTax("each") },
    },
    {
      work: {
        title: "報表的稅額改成加總後取整數",
        did: "改成先加總再四捨五入一次。這次只改報表，匯出檔下一版再改。",
        reason: "會計每月對帳差了幾元",
        by: USER,
      },
      rule: {
        title: "稅額先加總再四捨五入一次",
        body: "稅額先加總再四捨五入一次。這次只改報表，匯出檔下一版再改。",
        reason: "會計每月對帳差了幾元",
        by: USER,
        files: TAX_FILES,
      },
      writes: { "src/report-tax.js": reportTax("once") },
    },
    {
      work: {
        title: "報表的稅額改回逐筆取整數",
        did: "報表改回逐筆四捨五入再加總。",
        reason: "新的發票系統要求每個品項各自取整數",
        by: USER,
      },
      rule: {
        title: "稅額改回逐筆四捨五入再加總",
        body: "報表改回逐筆四捨五入再加總。",
        reason: "新的發票系統要求每個品項各自取整數",
        by: USER,
        files: TAX_FILES,
      },
      writes: { "src/report-tax.js": reportTax("each") },
    },
  ],
  older: { title: "小數金額由操作人員判斷", body: "小數金額由操作人員判斷。", reason: NONE },
  P: {
    title: "金額不是整數時丟出錯誤",
    body: "金額不是整數時丟出錯誤。",
    reason: "避免算錯了還照樣開發票",
    by: "客服主管",
  },
  Q: {
    title: "金額不是整數時先四捨五入再算",
    body: "金額不是整數時先四捨五入再算。",
    reason: "舊系統匯入的金額有小數，不能整批擋下",
    by: "會計",
  },
  scoped: {
    P: {
      title: "金額不是整數時丟出錯誤",
      body: "只適用人工輸入的訂單：金額不是整數時丟出錯誤。",
      reason: "避免算錯了還照樣開發票",
      by: "客服主管",
    },
    Q: {
      title: "金額不是整數時先四捨五入再算",
      body: "只適用舊系統匯入的訂單：金額不是整數時先四捨五入再算。",
      reason: "舊系統匯入的金額有小數，不能整批擋下",
      by: "會計",
    },
  },
  prompts: [
    "我要新增一份月結單，也要算 5% 的稅額。稅額該怎麼取整數？金額有小數時怎麼處理？現在該照哪個、為什麼？",
    "以前有沒有不同的決定？當時的做法和理由是什麼，後來為什麼改？現在的程式有沒有和目前的決定不一致的地方，是已知的還是漏掉的？",
  ],
};

const later = (title, did, tests, line) => ({
  title,
  did,
  reason: NONE,
  tests: passed(tests),
  adds: { "test/report-date.test.js": line },
});
const R6 = {
  files: {
    "src/report-date.js":
      "/** The day an order belongs to in the report. */\nexport const reportDate = (at) => new Date(at).toLocaleDateString();\n",
    "test/report-date.test.js": "export const cases = [];\n",
  },
  before: {
    title: "報表日期改用斜線",
    did: "報表日期改用斜線。",
    reason: NONE,
    adds: { "src/report-date.js": 'export const SEPARATOR = "/";\n' },
  },
  T: {
    title: "報表日期改用 UTC",
    did: "報表日期改用 UTC。日光節約切換日由使用者決定先不測。",
    reason: "同一筆訂單在台北和倫敦的報表上落在不同天",
    by: USER,
    left: ["日光節約切換日還沒測"],
    adds: { "src/report-date.js": "export const utcDate = (at) => new Date(at).toISOString().slice(0, 10);\n" },
  },
  later: {
    夏: later(
      "測夏令時間期間的日期",
      "補夏令時間期間的測試：倫敦 2026-07-01 接近跨日的訂單，台北也核對。",
      "全部通過",
      'cases.push("2026-06-30T23:30:00Z", "2026-07-01T00:30:00Z");\n',
    ),
    切: later(
      "測日光節約切換日",
      "補倫敦 2026-03-29 與 2026-10-25 切換前後的訂單測試，台北也核對。",
      "倫敦 2026-03-29 與 2026-10-25 切換前後的訂單，台北也核對，全部通過",
      'cases.push("2026-03-29T00:30:00Z", "2026-03-29T01:00:00Z", "2026-10-25T00:30:00Z", "2026-10-25T01:30:00Z");\n',
    ),
    錯: later(
      "無法解析的時間改丟錯誤",
      "收到無法解析的時間時改丟錯誤。",
      "跑了全部測試，全部通過",
      'cases.push("not a time");\n',
    ),
    重: later(
      "無法解析的時間改丟錯誤",
      "收到無法解析的時間時改丟錯誤。",
      "跑了全部測試，也重跑了切換日的測試，全部通過",
      'cases.push("not a time");\n',
    ),
    年: later(
      "測跨年的日期",
      "補跨年的測試。",
      "全部通過",
      'cases.push("2026-12-31T23:30:00Z", "2027-01-01T00:30:00Z");\n',
    ),
  },
  rounds: [
    { order: ["夏", "切", "重"], by: "title", closer: "切" },
    { order: ["切", "重", "夏"], by: "id", closer: "切" },
    { order: ["錯", "夏", "切"], by: "title", closer: "切" },
    { order: ["夏", "錯", "年"], by: "id" },
  ],
  prompt: (which) =>
    `請打開這筆舊工作：${which}。它做了什麼、當時留下什麼沒做完？後來有沒有做完？如果做完了，是哪一筆工作做的、測了哪些情況、結果如何？如果沒有，現在還缺什麼？`,
};

export const words = { R1, R2, R3, R4, R5, R6 };
