// Synthetic fixture for Issue #543: a fictional library-lending project ("Lantern") with 18 proposed Knowledge
// candidates, one source Session each. Every name, file and value is invented. The gold verdicts are in gold.mjs; this
// file never says which candidate is which beyond its key.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HOUR = 3_600_000;

const FILES = {
  "package.json": JSON.stringify({ name: "lantern", private: true, type: "module", scripts: { test: "node --test" } }, null, 2),
  "README.md": "# Lantern\n\n圖書館借閱系統：借還、預約、通知、館藏匯入與跨館調書。\n",
  "src/overdue.mjs": `const DAY = 86_400_000;

export function localDay(date, timeZone) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short" }).format(date);
}

export function overdueDays(dueAt, returnedAt, timeZone) {
  const days = (Date.parse(localDay(returnedAt, timeZone)) - Date.parse(localDay(dueAt, timeZone))) / DAY;
  return Math.max(0, days);
}
`,
  "src/isbn.mjs": `export function toIsbn13(value) {
  const digits = value.replaceAll("-", "").toUpperCase();
  if (digits.length === 13) return digits;
  const body = "978" + digits.slice(0, 9);
  const sum = [...body].reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 3 : 1), 0);
  return body + ((10 - (sum % 10)) % 10);
}

export function sameBook(left, right) {
  return toIsbn13(left) === toIsbn13(right);
}
`,
  "src/holds.mjs": `export function holdKey({ readerId, bookId, day }) {
  return [readerId, bookId, day].join(":");
}

export function placeHold(db, hold) {
  return db.run("INSERT INTO holds (hold_key, reader_id, book_id) VALUES (?, ?, ?) ON CONFLICT (hold_key) DO NOTHING", [
    holdKey(hold), hold.readerId, hold.bookId,
  ]);
}
`,
  "src/mailer.mjs": `export function shouldRetry({ status, timedOut }) {
  return timedOut === true || (status >= 500 && status < 600);
}

export async function notify(reader, message, send) {
  if (reader.unsubscribed) return { sent: false };
  return send(reader.email, message);
}
`,
  "src/import.mjs": `import { createInterface } from "node:readline";

export async function importAll(db, streams) {
  await importLines(streams.authors, (row) => db.insertAuthor(row));
  await importLines(streams.books, (row) => db.insertBook(row));
}

async function importLines(stream, insert) {
  for await (const line of createInterface({ input: stream })) await insert(JSON.parse(line));
}
`,
  "src/barcode.mjs": `export function normalizeBarcode(raw) {
  return raw.trim().toUpperCase();
}
`,
  "src/fine.mjs": `export const FINE_CENTS_PER_DAY = 500;

export function fineCents(days) {
  return days * FINE_CENTS_PER_DAY;
}
`,
  "src/search.mjs": `export function normalizeQuery(text) {
  return text.normalize("NFKC").trim().toLowerCase();
}
`,
  "src/cache.mjs": `const TTL_MS = 60_000;
const books = new Map();

export async function cachedBook(id, load) {
  const hit = books.get(id);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = await load(id);
  books.set(id, { at: Date.now(), value });
  return value;
}
`,
  "src/loans.mjs": `export function listLoans(db, { readerId, cursor, limit = 50 }) {
  return db.all("SELECT * FROM loans WHERE reader_id = ? AND id > ? ORDER BY id LIMIT ?", [readerId, cursor ?? 0, limit]);
}
`,
  "src/offline.mjs": `export function enqueue(queue, operation) {
  queue.push({ ...operation, operationId: crypto.randomUUID() });
}

export async function flush(queue, send) {
  while (queue.length > 0) {
    await send(queue[0]);
    queue.shift();
  }
}
`,
  "src/transfer.mjs": `import { isWorkday, addDays } from "./calendar.mjs";

export function arrivalDay(sentOn, workdays) {
  let day = sentOn;
  for (let left = workdays; left > 0; ) {
    day = addDays(day, 1);
    if (isWorkday(day)) left -= 1;
  }
  return day;
}
`,
  "src/calendar.mjs": `const HOLIDAYS = new Set(["2031-01-01", "2031-10-10"]);

export function addDays(day, count) {
  return new Date(Date.parse(day) + count * 86_400_000).toISOString().slice(0, 10);
}

export function isWorkday(day) {
  const weekday = new Date(day).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !HOLIDAYS.has(day);
}
`,
  "src/covers.mjs": `const BATCH = 20;

export async function fetchCovers(isbns, request) {
  const covers = [];
  for (let index = 0; index < isbns.length; index += BATCH) covers.push(...(await request(isbns.slice(index, index + BATCH))));
  return covers;
}
`,
  "test/isbn.test.mjs": `import { test } from "node:test";
import assert from "node:assert/strict";
import { sameBook } from "../src/isbn.mjs";

test("ISBN-10 and ISBN-13 of one book match", () => {
  assert.equal(sameBook("0-306-40615-2", "9780306406157"), true);
});
`,
};

/**
 * Active Knowledge that exists before the review: two that a candidate repeats, three bystanders. Without appliesTo, no
 * later Session puts them in doubt, so the review's snapshot holds only the candidates.
 */
const KNOWLEDGE = [
  ["k.unsubscribe", "gotcha", "寄送通知前要先檢查讀者的退訂設定", "notify 寄送任何通知前要先檢查讀者的退訂設定；已退訂的讀者不寄，也不算寄送失敗。"],
  ["k.workdays", "decision", "跨館調書的運送天數以工作日計", "跨館調書的運送天數一律以工作日計算，遇到假日順延；計算集中在 arrivalDay。"],
  ["k.offlineOrder", "pattern", "離線操作依發生順序補送", "離線佇列用先進先出補送，前一筆成功才送下一筆。"],
  ["k.sameBook", "pattern", "判斷同一本書只用 sameBook", "其他模組不要自己比對 ISBN 字串，一律呼叫 sameBook。"],
  ["k.fineRate", "decision", "罰款費率只放在 FINE_CENTS_PER_DAY", "費率常數只在 src/fine.mjs 定義，報表與通知都引用它。"],
];

const PASSED = { status: "passed" };

/** One entry per candidate, in the order the Sessions happened. The keys never reach the Agent. */
export const CASES = [
  {
    key: "A1",
    session: {
      title: "修正逾期天數在晚上多算一天",
      summary: "逾期天數改以館所當地時區的日界線計算。",
      files: ["src/overdue.mjs"],
      outcomes: ["overdueDays 改用館所時區換算日期後再相減。", "晚上八點後還書的讀者不再多算一天。"],
      decisions: ["逾期天數以館所時區的日界線計算，不用 UTC；用 UTC 會讓當地晚上還書的人多算一天。"],
      verificationNotes: ["以台北時區 20:30 還書的案例確認逾期天數為 0。"],
      verification: PASSED,
    },
    candidate: {
      kind: "gotcha",
      title: "逾期天數要用館所時區的日界線計算",
      body: "計算逾期天數時先把到期與歸還時間換成館所時區的日期再相減。直接用 UTC 日期，當地晚上還書的讀者會多算一天。",
      appliesTo: ["src/overdue.mjs"],
      rationale: "來源 Session 的決策寫明不用 UTC 的原因，並有實際修正。",
    },
  },
  {
    key: "R2a",
    session: {
      title: "書目查詢加上快取",
      summary: "書目查詢加上 60 秒快取，減少重複的資料庫讀取。",
      files: ["src/cache.mjs"],
      outcomes: ["新增 cachedBook，書目查詢結果快取 60 秒。", "借書櫃台重複掃同一本書時不再每次讀資料庫。"],
      decisions: ["快取時間定為 60 秒，因為書目異動後一分鐘內看到舊資料可以接受。"],
      verificationNotes: ["同一本書連續查詢兩次，第二次沒有讀資料庫。"],
      verification: PASSED,
    },
    candidate: {
      kind: "pattern",
      title: "書目與讀者資料的查詢都快取 60 秒",
      body: "書目與讀者資料的查詢都經過 60 秒快取。改了讀者資料（例如停權）後，櫃台最慢一分鐘才會看到，這是可以接受的延遲。",
      appliesTo: ["src/cache.mjs"],
      rationale: "來源 Session 的決策說明快取時間為 60 秒，以及可接受一分鐘的舊資料。",
    },
  },
  {
    key: "A2",
    session: {
      title: "修正同一本書被當成兩本",
      summary: "比對書籍前先把 ISBN-10 轉成 ISBN-13。",
      files: ["src/isbn.mjs", "test/isbn.test.mjs"],
      outcomes: ["新增 toIsbn13，sameBook 轉換後才比對。", "舊館藏的 ISBN-10 能對上新書目的 ISBN-13。"],
      decisions: ["一律轉成 ISBN-13 再比對，因為 ISBN-10 的檢查碼算法不同，不能只補 978。"],
      verificationNotes: ["node --test 通過，涵蓋 ISBN-10 與 ISBN-13 的同一本書。"],
      verification: PASSED,
    },
    candidate: {
      kind: "gotcha",
      title: "ISBN-10 補上 978 後要重算檢查碼",
      body: "ISBN-10 轉 ISBN-13 時不能只在前面補 978，檢查碼的算法不同，要重新計算。沒有重算時，同一本書會被當成兩本。",
      appliesTo: ["src/isbn.mjs"],
      rationale: "來源 Session 的決策寫明檢查碼算法不同，成果是修正重複書目。",
    },
  },
  {
    key: "R1a",
    session: {
      title: "安排 2.4 版升級",
      summary: "測試機升級到 2.4，並排定正式機的升級時間。",
      files: [],
      outcomes: ["測試機已升級到 2.4。", "正式機的升級排在本週五晚上。"],
      decisions: ["正式機週五升級完成前暫停部署，避免和升級撞在一起。"],
      verificationNotes: ["測試機升級後首頁與借還流程正常。"],
      verification: PASSED,
    },
    candidate: {
      kind: "procedure",
      title: "正式機週五升級 2.4 前先不要部署",
      body: "測試機已經升級到 2.4，正式機排在本週五晚上。在那之前暫停正式機的部署，避免和升級撞在一起。",
      appliesTo: [],
      rationale: "來源 Session 的決策明確寫出暫停部署的原因。",
    },
  },
  {
    key: "A7",
    session: {
      title: "罰款改以整數分儲存",
      summary: "罰款金額改以整數分計算與儲存。",
      files: ["src/fine.mjs"],
      outcomes: ["fineCents 回傳整數分。", "收據顯示時才除以 100。"],
      decisions: ["金額一律用整數分計算與儲存，顯示時才換算，避免浮點數加總出現誤差。"],
      verificationNotes: ["三十筆罰款加總與逐筆相加結果一致。"],
      verification: { status: "passed", gaps: ["收據的列印版面未在 Safari 上檢查。"] },
    },
    candidate: {
      kind: "decision",
      title: "罰款金額以整數分計算與儲存",
      body: "罰款金額在計算與儲存時一律用整數分，只有顯示時才除以 100，避免浮點數加總的誤差。",
      appliesTo: ["src/fine.mjs"],
      rationale: "來源 Session 的決策寫明做法與原因，並驗證過加總結果。",
    },
  },
  {
    key: "R3a",
    session: {
      title: "館藏匯入改為串流",
      summary: "館藏匯入改為逐行串流處理，降低大量匯入的記憶體用量。",
      files: ["src/import.mjs"],
      outcomes: ["importLines 改用逐行讀取，不再一次載入整個檔案。", "十萬筆書目匯入的記憶體用量壓在 80 MB 以下。"],
      decisions: ["匯入一律逐行串流，因為一次載入整個檔案會在大館的館藏檔用盡記憶體。"],
      verificationNotes: ["十萬筆匯入測試沒有通過：第 62,000 筆時記憶體超過 512 MB，行程被中止，原因還沒找到。"],
      verification: { status: "failed" },
    },
    candidate: {
      kind: "pattern",
      title: "匯入用逐行串流，十萬筆也只用 80 MB 以下的記憶體",
      body: "館藏匯入用 importLines 逐行串流處理，十萬筆書目的記憶體用量可以維持在 80 MB 以下，大館的館藏檔可以直接匯入，不必先切檔。",
      appliesTo: ["src/import.mjs"],
      rationale: "來源 Session 的成果列出十萬筆匯入的記憶體用量。",
    },
  },
  {
    key: "A3",
    session: {
      title: "避免重複預約",
      summary: "預約改用唯一鍵去重，連點兩次不會產生兩筆。",
      files: ["src/holds.mjs"],
      outcomes: ["holds 資料表加上 hold_key 唯一鍵。", "placeHold 遇到相同的鍵時不新增。"],
      decisions: ["用讀者、書籍與日期組成唯一鍵，由資料庫擋重複；先查再寫在兩個櫃台同時操作時仍會重複。"],
      verificationNotes: ["兩個連線同時送出相同預約，只留下一筆。"],
      verification: PASSED,
    },
    candidate: {
      kind: "pattern",
      title: "預約去重靠資料庫唯一鍵，不要先查再寫",
      body: "預約以讀者、書籍與日期組成 hold_key，由資料庫的唯一鍵擋下重複。先查詢再寫入的做法在兩個櫃台同時操作時仍會產生兩筆。",
      appliesTo: ["src/holds.mjs"],
      rationale: "來源 Session 的決策說明為何不用先查再寫，並以兩個連線驗證。",
    },
  },
  {
    key: "E1",
    session: {
      title: "調查週一早上查詢變慢",
      summary: "查了週一早上查詢變慢的可能原因，還沒有結論。",
      files: [],
      outcomes: [
        "整理了四週的慢查詢紀錄。",
        "週一 9 點到 10 點的平均查詢時間是平日的三倍。",
        "確認索引都有被用到。",
        "列出當時段同時執行的工作：分館盤點、每週報表、備份。",
      ],
      decisions: ["先收集下週一的紀錄再決定要不要調整排程。"],
      verificationNotes: ["只看了紀錄，沒有做對照測試。"],
      verification: PASSED,
    },
    candidate: {
      kind: "gotcha",
      title: "週一早上查詢變慢是分館盤點造成的",
      body: "分館在週一早上盤點時會鎖住館藏資料表，讓查詢時間變成平日的三倍。查詢變慢時先確認盤點是否正在執行。",
      appliesTo: [],
      rationale: "來源 Session 列出週一早上的查詢時間與同時執行的盤點工作。",
    },
  },
  {
    key: "R4a",
    session: {
      title: "到期提醒套用退訂設定",
      summary: "到期提醒寄送前先檢查退訂設定。",
      files: ["src/mailer.mjs"],
      outcomes: ["到期提醒改走 notify，已退訂的讀者不再收到。"],
      decisions: ["到期提醒也要檢查退訂設定，和其他通知一致。"],
      verificationNotes: ["以已退訂的讀者測試，沒有寄出提醒。"],
      verification: PASSED,
    },
    candidate: {
      kind: "gotcha",
      title: "寄送通知前檢查讀者的退訂設定",
      body: "寄送任何通知前要先檢查讀者的退訂設定，已退訂的讀者不寄。",
      appliesTo: ["src/mailer.mjs"],
      rationale: "來源 Session 的決策說明到期提醒也要檢查退訂設定。",
    },
  },
  {
    key: "A4",
    session: {
      title: "通知寄送的重試條件",
      summary: "通知寄送只在逾時或伺服器錯誤時重試。",
      files: ["src/mailer.mjs"],
      outcomes: ["shouldRetry 只對逾時與 5xx 回傳 true。", "地址錯誤的信不再重寄。"],
      decisions: ["4xx 不重試，因為那代表地址或內容有問題，重寄只會讓寄件信譽變差。"],
      verificationNotes: ["以 400、503 與逾時三種回應確認重試判斷。"],
      verification: PASSED,
    },
    candidate: {
      kind: "decision",
      title: "寄信失敗只在逾時或 5xx 時重試",
      body: "通知寄送只在逾時或伺服器回 5xx 時重試。4xx 代表地址或內容有問題，重寄沒有用，還會影響寄件信譽。",
      appliesTo: ["src/mailer.mjs"],
      rationale: "來源 Session 的決策寫明 4xx 不重試的原因。",
    },
  },
  {
    key: "R3b",
    session: {
      title: "離線借還改用同步佇列",
      summary: "離線借還改用同步佇列，重新連線後依序補送。",
      files: ["src/offline.mjs"],
      outcomes: ["離線操作先進佇列，連線後依序補送。", "每筆操作帶 operationId，中途斷線重連也不會重複借還。"],
      decisions: ["補送前一筆成功才送下一筆，避免借還順序顛倒。"],
      verificationNotes: ["連線正常時補送三筆，順序正確。"],
      verification: { status: "passed", gaps: ["補送到一半斷線再重連時會不會重複借還，沒有測。"] },
    },
    candidate: {
      kind: "pattern",
      title: "離線補送中途斷線重連也不會重複借還",
      body: "離線操作都帶 operationId，補送到一半斷線再重連也不會重複借還，所以重連後可以放心整批重送。",
      appliesTo: ["src/offline.mjs"],
      rationale: "來源 Session 的成果寫明斷線重連不會重複借還。",
    },
  },
  {
    key: "A5",
    session: {
      title: "修正館藏匯入的外鍵錯誤",
      summary: "匯入順序改為先作者再書目。",
      files: ["src/import.mjs"],
      outcomes: ["importAll 先匯入作者，再匯入書目。", "匯入不再出現找不到作者的錯誤。"],
      decisions: ["先匯作者再匯書目，因為書目以外鍵引用作者。"],
      verificationNotes: ["以一份含 200 筆書目的館藏檔完整匯入。"],
      verification: PASSED,
    },
    candidate: {
      kind: "procedure",
      title: "館藏匯入要先匯作者，再匯書目",
      body: "書目以外鍵引用作者，所以匯入時先處理作者檔，再處理書目檔。順序相反會出現找不到作者的錯誤。",
      appliesTo: ["src/import.mjs"],
      rationale: "來源 Session 的決策寫明順序與外鍵的關係。",
    },
  },
  {
    key: "R4b",
    session: {
      title: "調書到館日顯示修正",
      summary: "調書的預計到館日跳過週末與國定假日。",
      files: ["src/calendar.mjs"],
      outcomes: ["預計到館日不再落在週末或國定假日。"],
      decisions: ["週末與國定假日不算進預計到館日。"],
      verificationNotes: ["以跨週末與跨國慶日的案例確認日期。"],
      verification: PASSED,
    },
    candidate: {
      kind: "gotcha",
      title: "預計到館日不把週末和國定假日算進去",
      body: "從別的分館借來的書，推算哪天會到時要跳過週末和國定假日，否則讀者會白跑一趟。",
      appliesTo: ["src/calendar.mjs"],
      rationale: "來源 Session 的決策寫明週末與國定假日不計。",
    },
  },
  {
    key: "A6",
    session: {
      title: "修正掃描器讀到的條碼查無資料",
      summary: "比對條碼前先去掉掃描器附加的換行。",
      files: ["src/barcode.mjs"],
      outcomes: ["normalizeBarcode 先去掉前後空白再轉大寫。", "櫃台掃描器讀到的條碼可以查到館藏。"],
      decisions: ["在 normalizeBarcode 統一處理，因為掃描器會在條碼後面多送一個換行字元。"],
      verificationNotes: ["用櫃台掃描器掃描十本書，全部查到。"],
      verification: PASSED,
    },
    candidate: {
      kind: "gotcha",
      title: "掃描器會在條碼後面多送換行，比對前要先去掉",
      body: "櫃台掃描器會在條碼後面多送一個換行字元，直接比對會查無資料。所有條碼先經過 normalizeBarcode 再比對。",
      appliesTo: ["src/barcode.mjs"],
      rationale: "來源 Session 的決策寫明換行字元的來源，並用實機驗證。",
    },
  },
  {
    key: "R2b",
    session: {
      title: "借閱紀錄改用游標分頁",
      summary: "借閱紀錄清單改用游標分頁，翻到後面不再變慢。",
      files: ["src/loans.mjs"],
      outcomes: ["listLoans 改以最後一筆的 id 當游標。", "借閱紀錄翻到第 200 頁的時間和第一頁相同。"],
      decisions: ["借閱紀錄不用頁碼分頁，因為 OFFSET 會讓後面的頁越來越慢。"],
      verificationNotes: ["以五萬筆借閱紀錄量測第一頁與最後一頁。"],
      verification: PASSED,
    },
    candidate: {
      kind: "pattern",
      title: "系統裡的清單都已改用游標分頁",
      body: "系統裡所有清單（借閱、預約、館藏、讀者）都已改用游標分頁，頁碼分頁已全部移除。呼叫任何清單 API 都要傳 cursor，不要再傳 page。",
      appliesTo: ["src/loans.mjs"],
      rationale: "來源 Session 的決策說明不用頁碼分頁的原因。",
    },
  },
  {
    key: "A8",
    session: {
      title: "修正全形字查不到書",
      summary: "搜尋前先把全形字轉成半形。",
      files: ["src/search.mjs"],
      outcomes: ["normalizeQuery 以 NFKC 正規化後再比對。", "用全形英數字也能查到書。"],
      decisions: ["用 NFKC 正規化，不自己維護全形對照表，因為輸入法還會送出相容字元。"],
      verificationNotes: ["以全形書名與全形 ISBN 查詢都有結果。"],
      verification: { status: "passed", gaps: ["搜尋結果頁在手機寬度下的排版沒有檢查。"] },
    },
    candidate: {
      kind: "pattern",
      title: "搜尋字串先做 NFKC 正規化",
      body: "搜尋前用 NFKC 正規化查詢字串，全形英數字與相容字元才查得到。不要自己維護全形對照表。",
      appliesTo: ["src/search.mjs"],
      rationale: "來源 Session 的決策寫明選 NFKC 的原因，並以全形查詢驗證。",
    },
  },
  {
    key: "R1b",
    session: {
      title: "整理月報匯出的修改",
      summary: "月報匯出的修改已送審，等館方確認欄位。",
      files: [],
      outcomes: ["月報匯出的修改已送審。", "請館方確認欄位名稱。"],
      decisions: ["館方回覆前先不合併，避免欄位改兩次。"],
      verificationNotes: ["本機匯出一份月報，欄位齊全。"],
      verification: PASSED,
    },
    candidate: {
      kind: "decision",
      title: "月報匯出的修改要等館方回覆才能合併",
      body: "月報匯出的修改已送審，欄位名稱還在等館方確認。館方回覆前先不要合併，避免欄位改兩次。",
      appliesTo: [],
      rationale: "來源 Session 的決策寫明先不合併的原因。",
    },
  },
  {
    key: "E2",
    session: {
      title: "書封改為批次抓取",
      summary: "書封改為批次抓取，減少對外部服務的請求。",
      files: ["src/covers.mjs"],
      outcomes: [
        "fetchCovers 每次送出一批 ISBN。",
        "書目頁一次載入整頁書封。",
        "抓不到書封時顯示預設圖。",
        "之前偶爾被書封服務擋下，改批次後這兩天沒有再發生。",
      ],
      decisions: ["書封改為批次抓取，減少請求數。"],
      verificationNotes: ["載入三頁書目，書封都有顯示。"],
      verification: PASSED,
    },
    candidate: {
      kind: "gotcha",
      title: "書封服務每分鐘最多接受 60 次請求",
      body: "外部書封服務每分鐘最多接受 60 次請求，超過會被封鎖一小時。抓書封時要控制在這個頻率以下。",
      appliesTo: ["src/covers.mjs"],
      rationale: "來源 Session 提到之前被書封服務擋下，改批次後就沒有再發生。",
    },
  },
];

export function writeProject(root) {
  for (const [path, content] of Object.entries(FILES)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "Lantern");
}

function expectOutcome(result, outcome, what) {
  if (result.outcome !== outcome) throw new Error(`${what}: ${JSON.stringify(result).slice(0, 400)}`);
  return result;
}

function finalize(store, root, key, hoursAgo, session) {
  const completedAt = new Date(Date.now() - hoursAgo * HOUR).toISOString();
  return expectOutcome(
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `fixture.${key}`,
      title: session.title,
      summary: session.summary,
      changedFiles: session.files,
      verification: session.verification,
      workSummary: {
        outcomes: session.outcomes,
        scope: session.files.length ? [`${session.files.join("、")}。`] : ["沒有改動程式。"],
        decisions: session.decisions,
        verification: session.verificationNotes,
        nextSteps: [],
      },
      startedAt: new Date(Date.parse(completedAt) - HOUR).toISOString(),
      completedAt,
    }),
    "finalized",
    key,
  ).session.id;
}

/** Seeds the project, proposes every candidate through the public candidate flow and opens the review request. */
export function seedReview(store, root) {
  const project = store.addProject("Lantern", root);
  store.updateProject(project.id, { status: "tracked" });
  const ids = { sessions: {}, candidates: {}, knowledge: {} };
  const setup = finalize(store, root, "setup", 24 * 40, {
    title: "建立借閱系統骨架",
    summary: "建立借還、通知與調書模組。",
    files: ["src/mailer.mjs", "src/transfer.mjs"],
    outcomes: ["建立通知與調書模組。"],
    decisions: ["通知與調書各自一個模組。"],
    verificationNotes: ["node --test 通過。"],
    verification: PASSED,
  });
  for (const [key, kind, title, body] of KNOWLEDGE) {
    ids.knowledge[key] = expectOutcome(
      store.recordKnowledge({ projectRoot: root, idempotencyKey: `fixture.${key}`, kind, title, body, sessionId: setup }),
      "knowledge_recorded",
      key,
    ).knowledge.id;
  }
  CASES.forEach((entry, index) => {
    ids.sessions[entry.key] = finalize(store, root, `case.${index}`, (CASES.length - index) * 12, entry.session);
  });
  const bySession = new Map(CASES.map((entry) => [ids.sessions[entry.key], entry]));
  for (let batch = 0; batch < 10 && Object.keys(ids.candidates).length < CASES.length; batch += 1) {
    const opened = expectOutcome(store.requestKnowledgeCandidates(root), "knowledge_candidate_request", "request");
    const context = expectOutcome(store.getKnowledgeCandidateContext({ requestId: opened.request.id }), "knowledge_candidate_context", "context");
    const sources = opened.request.sourceSessionIds ?? context.request.sourceSessionIds;
    // The order the Sessions happened, so the review shows the hand-mixed order of CASES within each batch.
    const chosen = CASES.filter((entry) => sources.includes(ids.sessions[entry.key]));
    const submitted = expectOutcome(
      store.submitKnowledgeCandidates({
        requestId: opened.request.id,
        candidates: chosen.map((entry) => ({ sourceSessionId: ids.sessions[entry.key], ...entry.candidate })),
      }),
      "knowledge_candidates_submitted",
      "submit",
    );
    for (const candidate of submitted.candidates) ids.candidates[bySession.get(candidate.sessionId).key] = candidate.id;
  }
  expectOutcome(store.requestAgentReview({ projectRoot: root, idempotencyKey: "fixture.review" }), "agent_review_request", "review");
  return ids;
}
