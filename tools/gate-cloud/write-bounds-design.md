# 寫入上限 設計紅隊報告

H 1 M 3 L 5（對任務書裡的顧問規格）。方向正確，但照原規格做，單次結案、報告請求與整列大小仍會存進匯不回來的資料。

設計結論：H 0 M 0

**改規格後實作。** 要改四處：
1. 檢查遮蔽、合併後真正要存的值，並涵蓋所有入口。
2. R 在寫入時也要查。
3. 舊的超限 Session 只拒絕「變得更大」的寫入。
4. 寫入、匯出、匯入共用同一個量法。

資料表與匯出格式都不用動。沒有推送、沒有提交，產品工作目錄未改。

## 發現

所有反例在起點 `cc89b549` 都重現得到，是原本就有的問題。例外是 M2，它是照規格做才會出現的問題。

重跑指令（檔案全文在後面）：
- 起點：`pnpm exec vitest run tests/rt659/base-counterexamples.test.ts`
- 原型：`pnpm exec vitest run --root . --config packages/storage/vitest.config.ts tests/storage/rt659-write-bounds.test.ts`

### H1　A 只列「附加、合併」，單次寫入與報告請求也會存進匯不回來的值

| 反例 | 寫入內容 | 存下的結果 |
| --- | --- | --- |
| C1 | 一次結案，details 為 `"cookie:a=\n"` × 130,000（請求 ≤ 1.5 MB） | 遮蔽後 `details_json` 4,940,010 字元 |
| C1b | 一次結案，290,000 個 `1e20` | 6,380,007 字元（數字展開） |
| C2 | 一次結案，70 個檔案 × 20 筆依據 | `changed_files_provenance_json` 4,530,881 |
| C2b | 只用合併 | 檔案清單 2,357,892；檔案變更 2,409,481；同一檔的依據可累積到 180 筆 |
| C3 | 對 51,300 個 Session 建立報告請求 | `source_session_ids_json` 2,000,740 |

- C1、C1b、C2、C2b 兩條匯入都拒絕；C3 只試了整包匯入，被拒絕。
- 推翻嘗試：請求本身有 1.5 MB 上限，但遮蔽最多放大 3.70 倍（`cookie:a=`），數字展開約 4 倍，所以擋不住。
- 改法：檢查放在遮蔽、合併之後。Session 整列、事件、報告請求、報告摘要各有一個檢查點。

### M1　「經產品寫入只做到 11.9 MB，R 靠 B 擋就夠」不成立

- C4 只用一般產品寫入就做到 30,797,799 位元組，R 是 33,554,432。
- 純產品寫入的上限我估約 32.3 MB，剛好低於 R。但只要該列有一部分來自匯入，再附加一次就會超過 R，而且每個值都沒超過 V（測試 E10）。
- 改法：寫入時用同一個函式查 R。

### M2　照字面「|v′| > V 就拒絕」會凍結舊資料

- 反例 E3：舊摘要 2,000,005 字元。用整列檢查實作時，連改標題、加檔案都會被拒；逐步縮短但仍超過 V 也會被拒。
- 改法：只有在超限項目變得更大時才拒絕。

  `拒絕(w) ⟺ ∃ x ∈ over(row′)：size(x, row′) > size(x, row)`

### M3　只對齊單列上限的數字，兩條匯入仍會不同

- 反例 E9：三欄各約 2,000,000 個控制字元，前面是 `cookie:a=`。串流量的是檔案原文，會拒絕；整包量的是遮蔽後變短的列，會接受。
- 改法：`importedRow` 先量檔案的列，再量要存的列。兩條路徑用同一個函式、同一句訊息。
- 對齊到 32 MiB（串流的現值），不放寬。

### L

- **L1**：M 把每個數字與空值算成 32 位元組，所以距 32 MiB 約 1 KB 內的列會新被拒絕。這是刻意保守，避免遮蔽次數變大後越線。
- **L2**：手工改寫的檔案（加空白、把字元改成 `\u` 跳脫）仍可能只有串流拒絕。產品匯出的檔案不會這樣。
- **L3**：匯出若先碰到總列數或檔案大小上限，只會顯示那個原因，不附超限清單。
- **L4**：英文訊息在只有一筆時會寫成「1 values」。
- **L5**：記憶體版 `exportProjectData` 不檢查。它只有測試與效能腳本在用。

原型過程中我自己也抓到一個問題：第一版在每次結案多一次 SQL 讀取，登記的讀取量因此有 20 項不符。改成先用手上的字串長度判斷後，115 項全過。

## 逐項回答

### 1. 入口 × V／D／R

「現況」指起點上的情況。V、D、R 三欄寫的是新規格在哪裡檢查。

| 入口 | 現況與放大 | V | D | R |
| --- | --- | --- | --- | --- |
| 結案／完成開工記錄（Session 列） | 每項有上限、總量沒有；遮蔽最多 3.7 倍 | 寫完後查 | 固定形狀，不會太深 | 寫完後查 |
| 事件 details（`insertEvent`） | 只有 1.5 MB 請求上限；遮蔽 3.7 倍、數字約 4 倍 | `insertEvent` | 輸入檢查＋`insertEvent` | 兩個值，到不了 |
| 摘要附加／取代 | 單次 20,000 字元，附加沒有總量 | `runSessionWrite` | 不適用 | `runSessionWrite` |
| 中繼資料合併（檔案、依據、檔案變更） | 單次 200 筆，總量沒有 | 同上 | 固定形狀 | 同上 |
| 標題、工作摘要、驗證、網頁編輯、作廢 | 各有上限；工作摘要最多約 1.98M | 同上 | 固定形狀 | 同上 |
| 報告請求的來源清單 | 沒有上限，每筆約 39 字元 | INSERT 前查 | 固定形狀 | 到不了 |
| 報告摘要 | 輸入有上限，來源清單沒有 | INSERT 前查 | 固定形狀 | INSERT 前查 |
| 接手內容、圖表、知識頁、知識候選 | 200k、100k、12 × 8,000 字元、10 個來源 | 遠低於 V | 固定形狀 | 到不了 |
| 證據、複查、回填、伺服器觀察的 Git | 證據欄位各有上限；複查與回填 500 筆；Git 200 個路徑 | 低於 V；寫 Session 列時走上面的檢查 | 固定形狀 | 同左 |
| 匯入合併 | 逐列檢查 | 已有 | 已有 | 本次對齊 |
| 升級改寫、`db:redact`、隱藏副本 | 不能拒絕，否則無法升級或遮蔽 | 靠匯出列出 | 同左 | 同左 |

**能不能只有一個共用寫入點？** 不能。寫入語句約 60 處，沒有共同入口。可行的最小做法是一個共用量法加四個檢查點：
- `runSessionWrite`，涵蓋 7 個交易
- 結案
- `insertEvent`
- 報告的兩個 INSERT

### 2. 攻擊 ⊆

- 遮蔽變長、JSON 跳脫、代理對、組合字、合併後才超過、舊資料都放進隨機歷史。修正後沒有找到反例。
- 匯出量的是遮蔽後的列（E7），因為匯入讀到的就是它。

### 3. 拒絕會不會讓人少記

- 會碰到的只有接近 200 萬字元的內容，一般使用者不會碰到。
- 建議太深或太大的 details **整筆結案拒絕**，不要只丟掉該欄位。只丟欄位等於悄悄遺失資料，而 Agent 會以為已存好。
- 拒絕時什麼都沒寫，同一個 `idempotencyKey` 修正後可直接重送（MCP 測試已證實）。
- MCP 回傳 `code, error, field, size, limit, stored`。訊息寫明改用 `replace`，或另開一筆有連結的 Session。

### 4. 5,000 層

- 起點用 REST 送 5,000 層與 600,000 層都回 500。遞迴在 `packages/storage/src/private-tag-warnings.ts:28`。
- 原型在輸入檢查用逐層、無遞迴的掃描，回 400 並指出欄位。
- 1 MB 輸入的時間：單一長字串或極深約 0 ms，很寬的陣列 4–18 ms；文字掃描 1.3–3 ms；對照 `JSON.parse` 12–40 ms。

### 5. 太深的舊 details

- 用 M2 的規則，舊 Session 仍可讀、可編輯，匯出會列出它。可攜式匯出的出路仍是作廢後永久刪除，或改用完整備份。
- 更小的修法是加一個維護指令，把第 100 層以下收成一段文字。代價約 1 個提交、5–6 檔，要處理備份、遮蔽、內容版本與搜尋索引。沒有做。

### 6. 兩條匯入

1,000 份隨機檔案中接受 596、拒絕 404。兩條路徑的結果與訊息完全相同，拒絕訊息都有位置。

### 7. 匯出成本（95.4 MiB 合成資料）

| | 三次時間 | 記憶體峰值 |
| --- | --- | --- |
| 起點 | 587／589／590 ms | 167–169 MiB |
| 原型 | 654／694／664 ms（約 +14%） | 167–169 MiB |

輸出的雜湊值相同。登記的讀取量：起點與原型都是 115 項全過。

### 8. 既有的 open 測試

起點上 4 條全紅。

| 測試 | 判斷 |
| --- | --- |
| V3a 檔案清單 | 合理。改成「合併被拒、訊息有欄位／大小／上限、資料不變」。實際先超過的是 `changedFilesProvenance`（2,049,731），斷言不要寫死成 `changedFiles` |
| V3b 摘要 | 合理。改成附加被拒，再加「用 replace 可以存」 |
| V5 120 層 | 合理。改成輸入與儲存兩層都拒絕 |
| V4 列數 | **不要改成「寫入被拒」**。#733 已讓匯出拒絕超過 200,000 列；測試的 200,000 個事件加上專案與 Session 已超過總數。應改成「總共剛好 200,000 列可匯入，200,001 列匯出拒絕」。我實測兩條匯入在 200,000 都接受、200,001 都拒絕 |

這三條確實是改測試的預期，需要主會話確認。理由是檔頭原本就寫明用寫入上限收掉。

### 9. 隨機歷史

520 段，真的資料庫，兩條匯入：
- 寫入成功 1,629 次、拒絕 377 次（長度 205、深度 51、整列 12、輸入檢查 109）。
- 每次拒絕後，Session、事件、摘要更新三張表的內容雜湊都不變。
- 431 段匯出後兩條都匯回，內容相同。唯一差異是專案變「暫停」，這是原設計。
- 89 段帶舊超限資料，匯出列出的清單與獨立寫的判定完全相同。

## 給實作者的最終規格

### 式子

```
V = 2,000,000 個 UTF-16 單位；D = 100 層；R = 33,554,432 位元組
M(row) = JSON.stringify(row) 的 UTF-8 位元組數，每個數字與 null 算 32
over(row) = {v : |v| > V} ∪ {v ∈ *_json : depth(v) > D} ∪ {row : M(row) > R}

寫入  row′ = 遮蔽、正規化、合併之後要存的列
      拒絕 ⟺ ∃ x ∈ over(row′)：size(x, row′) > size(x, row)（新列的 size(x, row) = 0）
      拒絕 ⟹ 整個交易取消；回報欄位、大小、上限、目前大小、怎麼做
匯出  F = ⋃ over(遮蔽後的列)；F ≠ ∅ ⟹ 不留檔、不覆蓋；給 |F| 與前 20 筆
匯入  over(檔案的列).bytes = ∅ 且 over(要存的列) = ∅；兩條路徑同一函式、同一訊息
結案免讀取：Σ|v| ≤ V 且沒有隱藏副本 ⟹ over(row′) = ∅
```

### 提交切法

1. **A 寫入**
   - core 量法、儲存端檢查、schema 深度、REST 413／MCP 錯誤。
   - `docs/mcp-tools.md` 約第 490 行的說明、CHANGELOG、測試。
2. **B 匯出**
   - 收集清單、錯誤欄位、背景程序傳遞、REST／CLI 中英文字、使用文件、測試。
3. **C 匯入**
   - `importedRow`、`storedRowIssue`、串流訊息位置、深度訊息加序號。
   - 更新 `storedRowIssue` 註解裡的「Exceptions, known and open」。

### 必測反例

- C1、C1b、C2、C2b、C3
- E1–E10
- V4 的 200,000／200,001
- REST 5,000 與 600,000 層
- MCP 被拒後用同一個 key 重送
- `pnpm` 讀取量檢查（`read-paths.bench.mjs 5000 --work --check`）

### 錯版清單（20 種，全部被抓到）

| 編號 | 錯在哪裡 |
| --- | --- |
| M01 | 長度用 `>=` |
| M02 | 不看寫入前的大小，凍結舊資料 |
| M03 | 已超限的值可再變大 |
| M04 | 不查整列 |
| M05 | 整列用字元數 |
| M06 | 中繼資料沒檢查 |
| M07 | 儲存端不查事件 |
| M08 | 結案不查 Session 列 |
| M09 | 報告來源不查 |
| M10 | `length()` 代替 `octet_length()` |
| M11 | 匯出碰到第一筆就停 |
| M12 | 匯出量未遮蔽的列 |
| M13 | 清單標題沒遮蔽 |
| M14 | 找到超限仍寫檔 |
| M15 | 整包路徑不量檔案的列 |
| M16 | 深度多放一層 |
| M17 | 背景程序丟掉清單 |
| M18 | schema 沒有深度檢查 |
| M19 | 串流訊息沒有位置 |
| M20 | 結案的免讀取門檻太寬 |

- M15 第一次存活，因為我的 E9 沒有真的觸發遮蔽；修正 E9 後被抓到。
- 最後改了結案檢查後，重跑了 M02、M03、M07、M08、M10、M20；其餘 14 種是改動前的結果。

### 要改的既有測試（只有預期文字）

- `tests/server/project-data-import-error-parity.test.ts`「refuses a single row beyond the row size limit with a 413…」：訊息多了位置。
- `tests/schema/project-data-transfer.test.ts`「gives the same message for a 65-unit and a 100,000-unit column name」：`work_events.ccc…` 變成 `tables.work_events[0].ccc…`。
- 上面第 8 項的四條 open 測試。

## 原型的關鍵差異全文

### 新檔 `packages/core/src/project-data-limits.ts`

```ts
import { PROJECT_DATA_EXPORT_COLUMNS } from "./project-data-columns.js";

/*
 * The three limits an import holds a row to, and the one measure of them. A write, an export and an import all call
 * `projectDataRowExcess`, so
 *
 *   written ⊆ exported ⊆ imported        over(row) = {v : |v| > V} ∪ {v : depth(v) > D} ∪ {row : M(row) > R}
 *
 * |v| is in UTF-16 units and M in UTF-8 bytes of the row as JSON.stringify writes it, with a number or null counted as
 * OTHER_VALUE_BYTES. So M is at least the bytes written, and a later import that fills in a missing value or counts more
 * redactions does not lift a row over R.
 */
export const MAX_PROJECT_DATA_VALUE_LENGTH = 2_000_000;
// Far below what recursive consumers (JSON.stringify, zod, structured clone) can survive.
export const MAX_STORED_JSON_DEPTH = 100;
export const MAX_PROJECT_DATA_ROW_BYTES = 32 * 1024 * 1024;

const OTHER_VALUE_BYTES = 32;
/** The most bytes one UTF-16 unit takes in JSON: a control character or a lone surrogate, as `\u0001`. */
const MAX_JSON_BYTES_PER_UNIT = 6;

export type ProjectDataLimit = "length" | "depth" | "bytes";
export interface ProjectDataExcess {
  /** Absent for the row as a whole (`bytes`). */
  readonly column?: string;
  readonly limit: ProjectDataLimit;
  readonly size: number;
  readonly max: number;
}

type Row = Readonly<Record<string, unknown>>;

/** The deepest nesting of `text`, by a linear scan outside strings; stops above `stop`. Safe before JSON.parse. */
function jsonTextDepth(text: string, stop: number): number {
  let depth = 0;
  let deepest = 0;
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (inString) {
      if (code === 0x5c) {
        index += 1; // A backslash escapes the next character, including a quote.
      } else if (code === 0x22) {
        inString = false;
      }
    } else if (code === 0x22) {
      inString = true;
    } else if (code === 0x5b || code === 0x7b) {
      depth += 1;
      if (depth > deepest) {
        deepest = depth;
        if (deepest > stop) return deepest;
      }
    } else if ((code === 0x5d || code === 0x7d) && depth > 0) {
      depth -= 1;
    }
  }
  return deepest;
}

/** A single linear scan outside strings, safe on hostile text before JSON.parse. */
export function jsonTextExceedsDepth(text: string, limit: number = MAX_STORED_JSON_DEPTH): boolean {
  return text.length > limit && jsonTextDepth(text, limit) > limit;
}

/** `jsonTextExceedsDepth` of a parsed value, level by level: no recursion, and at most `limit` + 1 levels are read. */
export function jsonValueExceedsDepth(value: unknown, limit: number = MAX_STORED_JSON_DEPTH): boolean {
  let level: object[] = typeof value === "object" && value !== null ? [value] : [];
  for (let depth = 1; level.length > 0; depth += 1) {
    if (depth > limit) return true;
    const next: object[] = [];
    for (const container of level)
      for (const child of Array.isArray(container) ? (container as unknown[]) : Object.values(container))
        if (typeof child === "object" && child !== null) next.push(child);
    level = next;
  }
  return false;
}

/** UTF-8 bytes of `JSON.stringify(text)`. */
function jsonStringBytes(text: string): number {
  let bytes = 2;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20) bytes += code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 2 : 6;
    else if (code === 0x22 || code === 0x5c) bytes += 2;
    else if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code < 0xd800 || code > 0xdfff) bytes += 3;
    else {
      const next = code < 0xdc00 ? text.charCodeAt(index + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 6;
    }
  }
  return bytes;
}

/** M(row) over `columns`. */
function rowBytes(row: Row, columns: readonly string[]): number {
  return columns.reduce((sum, column) => {
    const value = row[column];
    return sum + column.length + 4 + (typeof value === "string" ? jsonStringBytes(value) : OTHER_VALUE_BYTES);
  }, 2);
}

/** Every way `row` of `table` is over a limit; empty for a row an import takes. Linear, and no copy of the row. */
export function projectDataRowExcess(table: keyof typeof PROJECT_DATA_EXPORT_COLUMNS, row: Row): ProjectDataExcess[] {
  const columns: readonly string[] = PROJECT_DATA_EXPORT_COLUMNS[table];
  const excess: ProjectDataExcess[] = [];
  let units = 0;
  for (const column of columns) {
    const value = row[column];
    if (typeof value !== "string") continue;
    units += value.length;
    if (value.length > MAX_PROJECT_DATA_VALUE_LENGTH)
      excess.push({ column, limit: "length", size: value.length, max: MAX_PROJECT_DATA_VALUE_LENGTH });
    if (column.endsWith("_json") && jsonTextExceedsDepth(value))
      excess.push({
        column,
        limit: "depth",
        size: jsonTextDepth(value, Number.POSITIVE_INFINITY),
        max: MAX_STORED_JSON_DEPTH,
      });
  }
  // A row whose text could not reach the limit even if every unit were escaped is not measured.
  if (units * MAX_JSON_BYTES_PER_UNIT + columns.length * 64 > MAX_PROJECT_DATA_ROW_BYTES) {
    const size = rowBytes(row, columns);
    if (size > MAX_PROJECT_DATA_ROW_BYTES) excess.push({ limit: "bytes", size, max: MAX_PROJECT_DATA_ROW_BYTES });
  }
  return excess;
}
```

### 新檔 `packages/storage/src/stored-value-limits.ts`

```ts
import {
  MAX_PROJECT_DATA_ROW_BYTES,
  MAX_PROJECT_DATA_VALUE_LENGTH,
  PROJECT_DATA_EXPORT_COLUMNS,
  projectDataRowExcess,
  type ProjectDataExcess,
  type ProjectDataTable,
} from "@work-intelligence/core";
import type { DatabaseSync } from "node:sqlite";
import { runImmediateTransaction } from "./sqlite-transaction.js";

/**
 * A write that would store what no import takes (`projectDataRowExcess`). It is thrown inside the write's transaction,
 * so nothing of the write is stored, and the same call can be sent again under its idempotency key.
 */
export class StoredValueTooLargeError extends Error {
  public readonly code = "stored_value_too_large";

  public constructor(
    public readonly field: string,
    public readonly excess: ProjectDataExcess,
    public readonly held: number | undefined,
    private readonly fix: string,
  ) {
    const unit = { length: "characters", depth: "levels of nesting", bytes: "bytes" }[excess.limit];
    const number = (value: number) => value.toLocaleString("en-US");
    super(
      `${field} would be ${number(excess.size)} ${unit}; the limit is ${number(excess.max)}` +
        `${held === undefined ? "" : ` and it now holds ${number(held)}`}. Nothing was stored. ${fix}`,
    );
    this.name = "StoredValueTooLargeError";
  }

  public holding(held: number): StoredValueTooLargeError {
    return new StoredValueTooLargeError(this.field, this.excess, held, this.fix);
  }
}

const sizeIn = (list: readonly ProjectDataExcess[], one: ProjectDataExcess) =>
  list.find((other) => other.column === one.column && other.limit === one.limit)?.size ?? 0;

/** Refuses a row a write is about to store. */
export function refuseOversizedRow(
  table: ProjectDataTable,
  row: Readonly<Record<string, unknown>>,
  field: (column: string | undefined) => string,
  fix: string,
): void {
  const [excess] = projectDataRowExcess(table, row);
  if (excess) throw new StoredValueTooLargeError(field(excess.column), excess, undefined, fix);
}

const SESSION_FIELDS: Readonly<Record<string, string>> = {
  summary: "summary",
  work_summary_json: "workSummary",
  changed_files_json: "changedFiles",
  changed_files_provenance_json: "changedFilesProvenance",
  changed_file_changes_json: "changedFileChanges",
  verification_json: "verification",
};
const SESSION_FIX =
  "Replace the value with a shorter one (mode `replace`), or record the rest in another Session linked to this one.";

const TEXT = PROJECT_DATA_EXPORT_COLUMNS.sessions;
const OCTETS = TEXT.map((column) => `coalesce(octet_length(${column}), 0)`);
// octet_length reads the record's header alone, and is at least the UTF-16 length; a unit is at most six JSON bytes.
const MAY_EXCEED = `SELECT max(${OCTETS.join(", ")}) > ${MAX_PROJECT_DATA_VALUE_LENGTH}
    OR (${OCTETS.join(" + ")}) * 6 + ${TEXT.length * 64} > ${MAX_PROJECT_DATA_ROW_BYTES} AS over
  FROM sessions WHERE id = ?`;

function sessionRow(db: DatabaseSync, sessionId: string): Record<string, unknown> | undefined {
  return db.prepare(`SELECT ${TEXT.join(", ")} FROM sessions WHERE id = ?`).get(sessionId) as
    Record<string, unknown> | undefined;
}

function sessionExcess(db: DatabaseSync, sessionId: string): ProjectDataExcess[] {
  const may = db.prepare(MAY_EXCEED).get(sessionId) as { over: number } | undefined;
  return may?.over ? projectDataRowExcess("sessions", sessionRow(db, sessionId)!) : [];
}

/**
 * One write of a Session, in its transaction: refused when it leaves the Session's row over a limit it was not already
 * as far over. So a Session an older version stored over a limit can still be read, edited and made smaller.
 *
 *   refuse(w) ⟺ ∃ x ∈ over(row'): size(x, row') > size(x, row)
 */
export function runSessionWrite<T>(db: DatabaseSync, sessionId: string, write: () => T): T {
  try {
    return runImmediateTransaction(db, () => {
      const before = sessionExcess(db, sessionId);
      const result = write();
      refuseGrownSession(db, sessionId, before);
      return result;
    });
  } catch (error) {
    if (!(error instanceof StoredValueTooLargeError) || error.excess.limit !== "length") throw error;
    // The write is rolled back, so the row again holds what the caller can replace: its size is part of the answer.
    const column = error.excess.column;
    const held = column === undefined ? undefined : sessionRow(db, sessionId)?.[column];
    throw typeof held === "string" ? error.holding(held.length) : error;
  }
}

/**
 * Whether a Session written with `values` could be over a limit, without a read. With T = the units of all its texts:
 * T ≤ V ⟹ every |v| ≤ V, and M ≤ 6T + the short columns < R.
 */
export function mayExceedLimits(values: Readonly<Record<string, unknown>>): boolean {
  const units = Object.values(values).reduce<number>(
    (sum, value) => sum + (typeof value === "string" ? value.length : 0),
    0,
  );
  return units > MAX_PROJECT_DATA_VALUE_LENGTH;
}

export function refuseGrownSession(
  db: DatabaseSync,
  sessionId: string,
  before: readonly ProjectDataExcess[] = [],
): void {
  const grown = sessionExcess(db, sessionId).find((excess) => excess.size > sizeIn(before, excess));
  if (!grown) return;
  const field = grown.column === undefined ? "The Session" : (SESSION_FIELDS[grown.column] ?? grown.column);
  throw new StoredValueTooLargeError(field, grown, undefined, SESSION_FIX);
}
```

### `packages/`（省略單純的 import 行）

```diff
--- packages/core/src/index.ts
+export * from "./project-data-limits.js";

--- packages/schema/src/index.ts   （從 core 匯入四個名稱；刪掉原地的 MAX_STORED_JSON_DEPTH、
                                    jsonTextExceedsDepth、MAX_PROJECT_DATA_VALUE_LENGTH 定義）
@@ const eventSchema
-  details: z.record(z.string(), z.unknown()).optional(),
+  // The one free-form value a request stores: its depth is refused here, before anything recursive reads it.
+  details: z
+    .record(z.string(), z.unknown())
+    .refine((details) => !jsonValueExceedsDepth(details), {
+      message: `details must not nest deeper than ${MAX_STORED_JSON_DEPTH} levels. Flatten the deep part (or put it in one string) and send the call again with the same idempotencyKey; nothing was stored.`,
+    })
+    .optional(),
@@
+export { jsonTextExceedsDepth, MAX_PROJECT_DATA_VALUE_LENGTH, MAX_STORED_JSON_DEPTH };
@@ createProjectDataRowChecker
-        message: `${table}.${boundedText(tooDeep[0])} 的巢狀層數不可超過 ${MAX_STORED_JSON_DEPTH} 層。`,
+        message: `tables.${table}[${index}].${boundedText(tooDeep[0])} 的巢狀層數不可超過 ${MAX_STORED_JSON_DEPTH} 層。`,

--- packages/storage/src/index.ts
+export { StoredValueTooLargeError } from "./stored-value-limits.js";
+export type { ProjectDataOversize } from "./project-data-export.js";

--- packages/storage/src/project-data-export.ts
+/** The rows an `export_too_large` export is refused for, over a limit of one value or one row. */
+export interface ProjectDataOversize {
+  /** Every one found, of which `items` names the first. */
+  readonly total: number;
+  readonly items: ReadonlyArray<
+    ProjectDataExcess & { readonly table: ProjectDataTable; readonly id: string; readonly sessionTitle?: string }
+  >;
+}
@@ class ProjectDataTransferError
-    public readonly limit?: "rows" | "bytes",
+    public readonly limit?: "rows" | "bytes" | "values",
+    public readonly oversize?: ProjectDataOversize,

--- packages/storage/src/project-data-export-stream.ts
+/** How many of the values over a limit a refusal names; the rest are counted. */
+const MAX_NAMED_OVERSIZE = 20;
+
+/** What of the export no import would take. From the first one on, rows are read to the end but no longer written. */
+class OversizeFindings {
+  private total = 0;
+  private readonly items: Array<ProjectDataOversize["items"][number]> = [];
+
+  public constructor(
+    private readonly db: DatabaseSync,
+    private readonly redactArchitectureDiagram: ArchitectureDiagramRedactor,
+  ) {}
+
+  public get found(): boolean {
+    return this.total > 0;
+  }
+
+  public add(table: ProjectDataTable, row: ProjectDataRow): void {
+    for (const excess of projectDataRowExcess(table, row)) {
+      this.total += 1;
+      if (this.items.length === MAX_NAMED_OVERSIZE) continue;
+      const sessionId = table === "sessions" ? row.id : row.session_id;
+      const sessionTitle = typeof sessionId === "string" ? this.title(sessionId) : undefined;
+      this.items.push({
+        ...excess,
+        table,
+        id: boundedText(String(row.id)),
+        ...(sessionTitle === undefined ? {} : { sessionTitle }),
+      });
+    }
+  }
+
+  public error(): ProjectDataTransferError {
+    return new ProjectDataTransferError("export_too_large", "The export has values no import accepts.", "values", {
+      total: this.total,
+      items: this.items,
+    });
+  }
+
+  private title(sessionId: string): string | undefined {
+    const row = this.db.prepare("SELECT id, title FROM sessions WHERE id = ?").get(sessionId) as
+      ProjectDataRow | undefined;
+    if (!row) return undefined;
+    const { value } = redactStoredColumn("sessions", "title", String(row.title), row, this.redactArchitectureDiagram);
+    return boundedText(value);
+  }
+}
@@ function writeTable(
   emit: (row: ProjectDataRow) => ProjectDataRow,
+  findings: OversizeFindings,
 ): void {
@@
   for (const row of fileRows(db, source)) {
-    writer.writeRow(index === 0 ? JSON.stringify(emit(row)) : `,${JSON.stringify(emit(row))}`);
+    const written = emit(row);
+    findings.add(source.table, written);
+    if (findings.found) continue;
+    writer.writeRow(index === 0 ? JSON.stringify(written) : `,${JSON.stringify(written)}`);
     index += 1;
@@ export function writeProjectDataExport(
+      const findings = new OversizeFindings(db, redactArchitectureDiagram);
@@
-      writeTable(output, db, sources.projects, true, mask("projects"));
+      writeTable(output, db, sources.projects, true, mask("projects"), findings);
@@
-      for (const table of PROJECT_DATA_TABLES.slice(2)) writeTable(later, db, sources[table], false, mask(table));
+      for (const table of PROJECT_DATA_TABLES.slice(2))
+        writeTable(later, db, sources[table], false, mask(table), findings);
@@
-      writeTable(output, db, sources.sessions, false, (row) => tally.session(maskSession(row)));
+      writeTable(output, db, sources.sessions, false, (row) => tally.session(maskSession(row)), findings);
+      if (findings.found) throw findings.error();

--- packages/storage/src/project-data-import-stream.ts
 export class ProjectDataImportSyntaxError extends Error {
-  public constructor(public readonly kind: ProjectDataImportSyntaxErrorKind) {
-    super(kind === "invalid_json" ? "Invalid JSON request body." : "匯入檔中有單筆資料過大，無法匯入。");
+  public constructor(
+    public readonly kind: ProjectDataImportSyntaxErrorKind,
+    message = "Invalid JSON request body.",
+  ) {
+    super(message);
@@
-export const MAX_IMPORT_ROW_BYTES = 32 * 1024 * 1024;
+export const MAX_IMPORT_ROW_BYTES = MAX_PROJECT_DATA_ROW_BYTES;
@@ private overLimit(capture: Capture): never {
-    if (capture.row) throw new ProjectDataImportSyntaxError("row_too_large");
+    const frame = this.frames.at(-1);
+    if (capture.row && frame?.kind === "rows")
+      throw new ProjectDataImportSyntaxError(
+        "row_too_large",
+        `匯入檔格式錯誤：${projectDataRowTooLargeMessage(frame.table, frame.index)}`,
+      );

--- packages/storage/src/project-data-stored-lists.ts
@@ export function importedRow(
+  // The file's row as it was read, then the row that will be stored: the stream meets the first in the file's bytes.
+  if (projectDataRowExcess(table, input).some(({ limit }) => limit === "bytes"))
+    return { issue: { path: ["tables", table, index], message: projectDataRowTooLargeMessage(table, index) } };
@@
+/** The one wording of a row over R, for both import paths. */
+export function projectDataRowTooLargeMessage(table: ProjectDataTable, index: number): string {
+  return `tables.${table}[${index}] 超過單筆資料 ${MAX_PROJECT_DATA_ROW_BYTES / (1024 * 1024)} MiB 的大小上限。`;
+}
@@ storedRowIssue
-  for (const [column, value] of Object.entries(row))
-    if (typeof value === "string" && value.length > MAX_PROJECT_DATA_VALUE_LENGTH)
-      return {
-        path: ["tables", table, index, column],
-        message: projectDataValueTooLongMessage(["tables", table, index, column]),
-      };
+  const [excess] = projectDataRowExcess(table, row);
+  if (excess) {
+    const path = ["tables", table, index, ...(excess.column === undefined ? [] : [excess.column])];
+    return {
+      path,
+      message:
+        excess.limit === "bytes"
+          ? projectDataRowTooLargeMessage(table, index)
+          : excess.limit === "depth"
+            ? `tables.${table}[${index}].${excess.column} 的巢狀層數不可超過 ${excess.max} 層。`
+            : projectDataValueTooLongMessage(path),
+    };
+  }

--- packages/storage/src/report-synthesis-service.ts
@@ createReportSynthesisRequest（INSERT 前；INSERT 改用 sourceSessionIds）
+    const sourceSessionIds = JSON.stringify(
+      this.store.listReportIds({ completedIn: periods.range, projectId: input.projectId ?? undefined }),
+    );
+    refuseOversizedRow(
+      "report_synthesis_requests",
+      { source_session_ids_json: sourceSessionIds },
+      () => "The report's list of source Sessions",
+      "Ask for a shorter range, or for one project.",
+    );
@@ 發布摘要（原本 .run({...}) 的物件原封不動移到 const version，INSERT 改成 .run(version)）
+      refuseOversizedRow(
+        "report_summaries",
+        {
+          themes_json: version.themes,
+          highlights_json: version.highlights,
+          verification_json: version.verification,
+          comparison_json: version.comparison,
+          risks_json: version.risks,
+          decisions_json: version.decisions,
+          next_steps_json: version.nextSteps,
+          source_session_ids_json: version.sourceSessionIds,
+          executive_summary: version.executiveSummary,
+        },
+        (column) => `The report's ${column ?? "text"}`,
+        "Shorten the blocks and publish again.",
+      );

--- packages/storage/src/server-facts.ts
+/**
+ * The one place a work event is written: `origin` is 'server' for a fact and NULL for anything else. `field` names the
+ * event in the refusal of one that is over a limit of the import.
+ */
+export function insertEvent(
+  db: DatabaseSync,
+  sessionId: string,
+  event: Insertable,
+  fallbackOccurredAt: string,
+  field = "event",
+): void {
+  const details = event.details ? JSON.stringify(event.details) : null;
+  refuseOversizedRow(
+    "work_events",
+    { summary: event.summary, details_json: details },
+    (column) => (column === "details_json" ? `${field}.details` : field),
+    "Shorten it (keep the conclusion, not the whole output) and send the call again with the same idempotencyKey.",
+  );
@@
-    details: event.details ? JSON.stringify(event.details) : null,
+    details,

--- packages/storage/src/session-record-service.ts   （7 個交易，只換外層函式）
-    const { written, session } = runImmediateSqlTransaction(this.db, () => {
+    const { written, session } = runSessionWrite(this.db, sessionId, () => {
-    const written = runImmediateSqlTransaction<…>(this.db, () => {
+    const written = runSessionWrite<…>(this.db, input.sessionId, () => {
-    return runImmediateSqlTransaction(this.db, (): UpdateSessionSummaryResult => {
+    return runSessionWrite(this.db, input.sessionId, (): UpdateSessionSummaryResult => {
-    return runImmediateSqlTransaction(this.db, (): UpdateSessionTitleResult => {
+    return runSessionWrite(this.db, input.sessionId, (): UpdateSessionTitleResult => {
-    const result = runImmediateSqlTransaction(this.db, (): UpdateSessionWorkSummaryResult => {
+    const result = runSessionWrite(this.db, input.sessionId, (): UpdateSessionWorkSummaryResult => {
-    return runImmediateSqlTransaction(this.db, (): SaveSessionEditsResult => {
+    return runSessionWrite(this.db, input.sessionId, (): SaveSessionEditsResult => {
-    return runImmediateSqlTransaction(this.db, () => {          // setSessionVoid
+    return runSessionWrite(this.db, input.sessionId, () => {

--- packages/storage/src/store.ts   （finalizeSession）
-      for (const event of storedEvents) insertEvent(this.db, sessionId, event, completedAt);
+      storedEvents.forEach((event, index) => insertEvent(this.db, sessionId, event, completedAt, `events[${index}]`));
@@
       hideSessionCopies(this.db, sessionId, hidden);
+      if (hidden.length > 0 || mayExceedLimits(sessionColumns)) refuseGrownSession(this.db, sessionId);
```

### `apps/`

```diff
--- apps/mcp/src/server.ts   （failureResponse）
+  if (error instanceof StoredValueTooLargeError) {
+    const { code, field, excess, held } = error;
+    return {
+      isError: true,
+      ...textResult({ code, error: error.message, field, size: excess.size, limit: excess.max, stored: held }),
+    };
+  }

--- apps/server/src/backup-worker-client.ts
   limit?: ProjectDataTransferError["limit"];
+  oversize?: ProjectDataTransferError["oversize"];
@@
-    return new ProjectDataTransferError(error.code as ProjectDataTransferErrorCode, error.message, error.limit);
+    return new ProjectDataTransferError(
+      error.code as ProjectDataTransferErrorCode,
+      error.message,
+      error.limit,
+      error.oversize,
+    );

--- apps/server/src/backup-worker.ts
-    } & Pick<SerializedWorkerError, "limit">;
+    } & Pick<SerializedWorkerError, "limit" | "oversize">;
@@
+      ...(candidate.oversize === undefined ? {} : { oversize: candidate.oversize }),

--- apps/server/src/cli-core.ts
-      fail(projectExportTooLargeMessage(error.limit, scope.type, language));
+      fail(projectExportTooLargeMessage(error.limit, scope.type, language, error.oversize));

--- apps/server/src/server.ts
+      if (error instanceof StoredValueTooLargeError) {
+        sendError(response, 413, error.message);
+        return;
+      }

--- apps/server/src/http.ts
+const OVERSIZE_TEXT: Record<
+  DisplayLanguage,
+  {
+    lead: (total: number) => string;
+    item: (where: string, excess: ProjectDataExcess) => string;
+    more: (count: number) => string;
+    fix: string;
+  }
+> = {
+  "zh-TW": {
+    lead: (total) => `沒有匯出：有 ${total.toLocaleString("en-US")} 處超過匯入能接受的大小，匯出的檔案會無法匯入。`,
+    item: (where, { size, max, limit }) =>
+      `${where}：${size.toLocaleString("en-US")} ${{ length: "字元", depth: "層", bytes: "位元組" }[limit]}（上限 ${max.toLocaleString("en-US")}）`,
+    more: (count) => `另外還有 ${count.toLocaleString("en-US")} 處。`,
+    fix: "請縮短或刪除這些內容後再匯出，或改用完整備份。",
+  },
+  "en-US": {
+    lead: (total) =>
+      `Nothing was exported: ${total.toLocaleString("en-US")} values are over what an import accepts, so the file could not be imported. `,
+    item: (where, { size, max, limit }) =>
+      `${where}: ${size.toLocaleString("en-US")} ${{ length: "characters", depth: "levels", bytes: "bytes" }[limit]} (limit ${max.toLocaleString("en-US")})`,
+    more: (count) => ` and ${count.toLocaleString("en-US")} more.`,
+    fix: " Shorten or delete them and export again, or use a full backup.",
+  },
+};
+
+function oversizeMessage({ total, items }: ProjectDataOversize, language: DisplayLanguage): string {
+  const text = OVERSIZE_TEXT[language];
+  const lines = items.map((item) =>
+    text.item(
+      `${item.sessionTitle === undefined ? item.id : `「${item.sessionTitle}」`} ${item.table}${item.column ? `.${item.column}` : ""}`,
+      item,
+    ),
+  );
+  return [
+    text.lead(total),
+    lines.join(language === "zh-TW" ? "；" : "; "),
+    language === "zh-TW" ? "。" : ".",
+    total > items.length ? text.more(total - items.length) : "",
+    text.fix,
+  ].join("");
+}
@@ projectExportTooLargeMessage
+  oversize?: ProjectDataOversize,
 ): string {
+  if (oversize) return oversizeMessage(oversize, language);
   const text = EXPORT_TOO_LARGE_TEXT[language];
-  return `${text[limit ?? "bytes"]}${text[scope]}`;
+  return `${text[limit === "rows" ? "rows" : "bytes"]}${text[scope]}`;
@@ sendProjectDataTransferError
-        projectExportTooLargeMessage(error.limit, exported.scope, exported.language),
+        projectExportTooLargeMessage(error.limit, exported.scope, exported.language, error.oversize),
```

## 未追蹤測試檔全文

### `tests/storage/rt659-write-bounds.test.ts`（原型）

```ts
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { finalizeSessionInputSchema, updateSessionMetadataInputSchema } from "../../packages/schema/src/index.js";
import {
  ProjectDataTransferError,
  readProjectDataImportFile,
  StoredValueTooLargeError,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { type Fixture, fixture } from "../helpers/repro-fixture.js";

// Synthetic data only. The oracle below is written apart from the product's measure.
const V = 2_000_000;
const D = 100;
const R = 33_554_432;
const SHARD = Number(process.env.RT_SHARD ?? 0);
const SHARDS = Number(process.env.RT_SHARDS ?? 1);
const HISTORIES = Number(process.env.RT_HISTORIES ?? 40);
const FILES = Number(process.env.RT_FILES ?? 60);

function random(seed: number) {
  let s = (seed * 2_654_435_761) >>> 0 || 1;
  const next = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4_294_967_296;
  };
  const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  return { next, int, pick: <T>(list: readonly T[]) => list[int(0, list.length - 1)] as T };
}
type Random = ReturnType<typeof random>;

const UNITS = ["w", "\u6f22", "\u0001", "\u{1f600}", "e\u0301", '"\\', "token=abcdefgh ", "cookie:a=\n", "line\n"];
const textOf = (unit: string, length: number) => unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
function nested(depth: number): Record<string, unknown> {
  let value: unknown = 1;
  for (let level = 1; level < depth; level += 1) value = level % 2 ? [value] : { n: value };
  return { n: value };
}
function oracleDepth(value: unknown): number {
  let deepest = 0;
  const stack: Array<[unknown, number]> = [[value, 0]];
  while (stack.length > 0) {
    const [one, depth] = stack.pop()!;
    if (typeof one !== "object" || one === null) continue;
    deepest = Math.max(deepest, depth + 1);
    for (const child of Object.values(one)) stack.push([child, depth + 1]);
  }
  return deepest;
}
/** Every limit the masked export of the database is over, as `table.column:limit`. */
function oracle(bundle: ProjectDataExport): string[] {
  const over: string[] = [];
  for (const [table, rows] of Object.entries(bundle.tables))
    for (const row of rows as unknown as Array<Record<string, unknown>>) {
      for (const [column, value] of Object.entries(row)) {
        if (typeof value !== "string") continue;
        if (value.length > V) over.push(`${table}.${column}:length`);
        if (column.endsWith("_json") && oracleDepth(JSON.parse(value)) > D) over.push(`${table}.${column}:depth`);
      }
      const bytes = Buffer.byteLength(JSON.stringify(row));
      if (bytes > R) over.push(`${table}:bytes`);
      // The measure may be at most 32 bytes a column above the bytes: no history below lands in that band.
      else if (bytes > R - 32 * 30) throw new Error("ambiguous row");
    }
  return over.sort();
}
const contentOf = (f: Fixture) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        f.db.prepare("SELECT * FROM sessions ORDER BY id").all(),
        f.db.prepare("SELECT * FROM work_events ORDER BY id").all(),
        f.db.prepare("SELECT * FROM session_summary_updates ORDER BY id").all(),
      ]),
    )
    .digest("hex");

interface Tally {
  refused: number;
  written: number;
  exported: number;
  listed: number;
  limits: Record<string, number>;
}

function finalizeInput(root: string, key: string, more: object = {}) {
  return {
    projectRoot: root,
    idempotencyKey: key,
    title: `Synthetic ${key}`,
    summary: "Synthetic.",
    completedAt: "2026-03-01T00:00:00.000Z",
    changedFiles: ["src/a.ts"],
    verification: { status: "passed" },
    ...more,
  };
}

/** One write of a random kind; the limits the product refused it for, or undefined when it stored. */
function write(
  f: Fixture,
  root: string,
  sessionId: string,
  r: Random,
  step: number,
): StoredValueTooLargeError | "schema" | undefined {
  const unit = r.pick(UNITS);
  const kind = r.pick([
    "append",
    "append",
    "replace",
    "files",
    "provenance",
    "changes",
    "title",
    "work",
    "finalize",
    "finalize",
  ]);
  try {
    if (kind === "append" || kind === "replace")
      f.store.updateSessionSummary({
        sessionId,
        idempotencyKey: `s${step}`,
        mode: kind,
        summary: `x${textOf(unit, r.int(1, 19_000))}x`,
      });
    else if (kind === "title")
      f.store.updateSessionTitle({ sessionId, idempotencyKey: `t${step}`, title: `T${step}` } as never);
    else if (kind === "work")
      f.store.updateSessionWorkSummary({
        sessionId,
        idempotencyKey: `w${step}`,
        workSummary: {
          outcomes: [`o${textOf(unit, r.int(1, 3_900))}o`],
          scope: [],
          decisions: [],
          verification: [],
          nextSteps: [],
        },
      } as never);
    else if (kind === "finalize") {
      const depth = r.pick([1, 50, 99, 100, 101, 105, 5_000]);
      const size = r.pick([10, 1_000, 1_000, 700_000]);
      const input = finalizeInput(root, `f${step}`, {
        events: [{ type: "note", summary: "Event.", details: { ...nested(depth), text: textOf(unit, size) } }],
      });
      // Half of the calls skip the request schema: storage refuses by itself what a caller of the store sends.
      f.store.finalizeSession(
        (r.next() < 0.5 || depth === 5_000 ? finalizeSessionInputSchema.parse(input) : input) as never,
      );
    } else {
      const wide = unit === "\u0001" ? "u" : unit.replace(/[\n\\]/g, "q");
      const name = (i: number) => `d${step}/${i}/${textOf(wide, r.int(1, 900)).trim() || "n"}z`;
      const count = r.pick([1, 5, 200]);
      const metadata =
        kind === "files"
          ? { changedFiles: Array.from({ length: count }, (_, i) => name(i)) }
          : kind === "changes"
            ? { changedFileChanges: Array.from({ length: count }, (_, i) => ({ path: name(i), status: "modified" })) }
            : {
                changedFiles: ["src/a.ts"],
                changedFilesProvenance: [
                  {
                    path: "src/a.ts",
                    sources: ["agent"],
                    references: Array.from({ length: 20 }, (_, i) => `${step}-${i} ${textOf(unit, 950)}z`),
                  },
                ],
              };
      f.store.updateSessionMetadata(
        updateSessionMetadataInputSchema.parse({ sessionId, changedFilesMode: "merge", ...metadata }) as never,
      );
    }
    return undefined;
  } catch (error) {
    if (error instanceof StoredValueTooLargeError) return error;
    if ((error as Error).name === "ZodError" && /nest deeper/.test(String((error as Error).message))) return "schema";
    throw error;
  }
}

/** Puts the Session near a limit, as many small writes would, or past it, as an older version could. */
function seed(f: Fixture, sessionId: string, r: Random, legacy: boolean, row: boolean) {
  const set = (column: string, value: string) =>
    f.db.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(value, sessionId);
  const over = legacy ? r.int(1, 30_000) : -r.int(0, 30_000);
  if (row) {
    const list = (length: number) => JSON.stringify([`${"\u6f22".repeat(length - 5)}z`]);
    set("summary", `x${"\u0001".repeat(V - 40_002)}x`);
    set("changed_files_json", list(V - 100));
    set("changed_file_changes_json", JSON.stringify([{ path: `${"\u6f22".repeat(V - 1_000)}z`, status: "modified" }]));
    set(
      "changed_files_provenance_json",
      JSON.stringify([{ path: "src/a.ts", sources: ["agent"], references: [`${"\u6f22".repeat(V - 1_000)}z`] }]),
    );
    const row = f.store.exportProjectData({ type: "all" }).tables.sessions[0];
    const left =
      R - Buffer.byteLength(JSON.stringify(row)) - 2_000 + (legacy ? r.int(4_000, 40_000) : -r.int(0, 60_000));
    set(
      "work_summary_json",
      JSON.stringify({
        outcomes: [`${"\u6f22".repeat(Math.floor(left / 3))}z`],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [],
      }),
    );
    return;
  }
  const column = r.pick([
    "summary",
    "summary",
    "changed_files_json",
    "changed_file_changes_json",
    "changed_files_provenance_json",
  ]);
  if (column === "summary") set("summary", textOf("w ", V + over - 1) + "z");
  else {
    const n = Math.floor((V + over - 200) / 500);
    const pad = (i: number) => `p${i}/`.padEnd(400, "a");
    const items = Array.from({ length: n }, (_, i) => pad(i));
    const make = (list: string[]) =>
      column === "changed_files_json"
        ? list
        : column === "changed_file_changes_json"
          ? list.map((path) => ({ path, status: "modified" }))
          : [{ path: "src/a.ts", sources: ["agent"], references: list }];
    const base = JSON.stringify(make(items)).length;
    items.push("b".repeat(Math.max(1, V + over - base - 40)));
    set(column, JSON.stringify(make(items)));
  }
}

function history(seedNumber: number, tally: Tally) {
  const r = random(seedNumber + 1);
  const f = fixture();
  const { root, id } = f.project("h");
  const finalized = f.store.finalizeSession(
    finalizeSessionInputSchema.parse(finalizeInput(root, "first")) as never,
  ) as unknown as { session: { id: string } };
  const sessionId = finalized.session.id;
  const legacy = seedNumber % 5 === 4;
  const nearRow = seedNumber % 25 === 3 || seedNumber % 50 === 4;
  if (legacy || seedNumber % 5 !== 0) seed(f, sessionId, r, legacy, nearRow);
  const steps = nearRow ? 3 : r.int(2, 6);
  // A history that starts within the limits may never leave them.
  const before = legacy ? oracle(f.store.exportProjectData({ type: "project", projectId: id })) : [];
  for (let step = 0; step < steps; step += 1) {
    const held = contentOf(f);
    const refused = write(f, root, sessionId, r, step);
    if (refused === undefined) {
      tally.written += 1;
      continue;
    }
    tally.refused += 1;
    // A refusal stores nothing, is over its limit, and grew what it is about.
    expect(contentOf(f)).toBe(held);
    if (refused === "schema") tally.limits.schema = (tally.limits.schema ?? 0) + 1;
    else {
      const { excess, held: stored } = refused;
      tally.limits[excess.limit] = (tally.limits[excess.limit] ?? 0) + 1;
      expect(excess.size).toBeGreaterThan(Math.max(excess.max, stored ?? 0));
      expect(refused.message).toContain(excess.size.toLocaleString("en-US"));
      expect(refused.message).toContain(excess.max.toLocaleString("en-US"));
    }
  }
  const bundle = f.store.exportProjectData({ type: "project", projectId: id });
  const over = oracle(bundle);
  // written ⊆ exported: a history adds no limit the older data was not already over.
  for (const one of over) expect(before).toContain(one);
  const directory = mkdtempSync(join(tmpdir(), "rt659-"));
  const target = join(directory, "export.json");
  try {
    if (over.length > 0) {
      let error: unknown;
      try {
        f.store.writeProjectDataExport({ type: "project", projectId: id }, target);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ProjectDataTransferError);
      const { limit, oversize } = error as ProjectDataTransferError;
      expect(limit).toBe("values");
      expect(oversize!.total).toBe(over.length);
      expect(
        oversize!.items.map((item) => `${item.table}${item.column ? `.${item.column}` : ""}:${item.limit}`).sort(),
      ).toEqual(over);
      expect(oversize!.items[0]!.sessionTitle).toBeTruthy();
      expect(existsSync(target)).toBe(false);
      expect(existsSync(`${target}.later`)).toBe(false);
      tally.listed += 1;
      // exported ⊆ imported, the other way: what the export refuses, both imports refuse.
      for (const path of IMPORT_PATHS) expect(() => importInto(path, bundle), path).toThrow();
      return;
    }
    f.store.writeProjectDataExport({ type: "project", projectId: id }, target);
    tally.exported += 1;
    // exported ⊆ imported, with the same content, on both paths and from the file itself.
    const text = readFileSync(target, "utf8");
    const written = JSON.parse(text) as ProjectDataExport;
    expect(written.tables).toEqual(bundle.tables);
    for (const path of IMPORT_PATHS)
      expect(importInto(path, written), path).toEqual({
        ...bundle.tables,
        // An imported project waits for the person to track it, by design.
        projects: bundle.tables.projects.map((project) => ({ ...project, status: "paused" })),
      });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function importInto(path: (typeof IMPORT_PATHS)[number], bundle: ProjectDataExport) {
  const destination = new WorkIntelligenceStore(":memory:");
  try {
    importThrough(path, destination, bundle);
    return destination.exportProjectData({ type: "all" }).tables;
  } finally {
    destination.close();
  }
}

describe("rt659", () => {
  it(`P: written, exported and imported over ${HISTORIES} histories`, () => {
    const tally: Tally = { refused: 0, written: 0, exported: 0, listed: 0, limits: {} };
    let ran = 0;
    for (let seedNumber = 0; seedNumber < HISTORIES; seedNumber += 1) {
      if (seedNumber % SHARDS !== SHARD) continue;
      ran += 1;
      try {
        history(seedNumber, tally);
      } catch (error) {
        throw new Error(`history ${seedNumber}: ${String((error as Error).message).slice(0, 1_500)}`, { cause: error });
      }
    }
    console.log("HISTORIES", ran, JSON.stringify(tally));
  }, 600_000);

  it(`Q: both import paths answer ${FILES} random files alike`, () => {
    const f = fixture();
    const { root, id } = f.project("q");
    f.store.finalizeSession(
      finalizeSessionInputSchema.parse(
        finalizeInput(root, "q", { events: [{ type: "note", summary: "Event.", details: { a: 1 } }] }),
      ) as never,
    );
    const base = JSON.stringify(f.store.exportProjectData({ type: "project", projectId: id }));
    const counts = { ran: 0, accepted: 0, refused: 0 };
    const destinations = { bundle: fixture().store, stream: fixture().store };
    const answer = (path: (typeof IMPORT_PATHS)[number], bundle: ProjectDataExport) => {
      try {
        importThrough(path, destinations[path], bundle);
        return "accepted";
      } catch (error) {
        return (error as Error).message;
      }
    };
    for (let file = 0; file < FILES; file += 1) {
      if (file % SHARDS !== SHARD) continue;
      const r = random(90_000 + file);
      const bundle = JSON.parse(base) as ProjectDataExport;
      const session = bundle.tables.sessions[0] as unknown as Record<string, unknown>;
      const event = bundle.tables.work_events[0] as unknown as Record<string, unknown>;
      const kind = file % 50 === 7 ? "row" : r.pick(["value", "depth", "depth", "masked", "small"]);
      if (kind === "value")
        session[r.pick(["summary", "title"])] = textOf(r.pick(["w", "\u6f22", "\u{1f600}"]), V + r.int(-2, 2));
      else if (kind === "masked")
        event.details_json = JSON.stringify({ t: textOf("cookie:a=\n", Math.floor(V / 3.8) + r.int(-9_000, 30_000)) });
      else if (kind === "depth") event.details_json = JSON.stringify(nested(r.int(97, 103)));
      else if (kind === "small") event.summary = textOf(r.pick(UNITS), r.int(1, 5_000));
      else {
        session.summary = `x${"\u0001".repeat(V - 2)}x`;
        for (const column of ["changed_files_json", "changed_files_provenance_json", "changed_file_changes_json"])
          session[column] = JSON.stringify(["\u6f22".repeat(V - 4)]);
        const left =
          R - Buffer.byteLength(JSON.stringify(session)) - 1_200 + r.pick([-3, -1, 400, 1_300, 5_000, 90_000]);
        session.title = `${"\u0001".repeat(Math.floor(left / 6))}t`;
      }
      const [whole, stream] = IMPORT_PATHS.map((path) => answer(path, bundle));
      expect(stream, `file ${file} ${kind}`).toBe(whole);
      counts.ran += 1;
      counts[whole === "accepted" ? "accepted" : "refused"] += 1;
      if (whole !== "accepted") expect(whole).toMatch(/tables\.[a-z_]+\[\d+\]/);
    }
    console.log("FILES", JSON.stringify(counts));
  }, 600_000);

  it("E1: nothing over a limit gives the bytes of the rows, and an existing file stays", () => {
    const f = fixture();
    const { root, id } = f.project("e");
    f.store.finalizeSession(finalizeSessionInputSchema.parse(finalizeInput(root, "e")) as never);
    const directory = mkdtempSync(join(tmpdir(), "rt659-"));
    try {
      const target = join(directory, "export.json");
      f.store.writeProjectDataExport({ type: "project", projectId: id }, target);
      const text = readFileSync(target, "utf8");
      expect(text).toBe(JSON.stringify(JSON.parse(text)));
      const kept = join(directory, "kept.json");
      writeFileSync(kept, "kept");
      f.db.prepare("UPDATE sessions SET summary = ?").run("w".repeat(V + 5));
      expect(() => f.store.writeProjectDataExport({ type: "project", projectId: id }, kept)).toThrow();
      expect(readFileSync(kept, "utf8")).toBe("kept");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("E2: every value over a limit is counted and the first 20 are named, with a masked title", () => {
    const f = fixture();
    const { root, id } = f.project("e2");
    for (let k = 0; k < 23; k += 1)
      f.store.finalizeSession(
        finalizeSessionInputSchema.parse(
          finalizeInput(root, `e${k}`, { events: [{ type: "note", summary: "E", details: { a: 1 } }] }),
        ) as never,
      );
    f.db.prepare("UPDATE work_events SET details_json = ? WHERE type = 'note'").run(JSON.stringify(nested(120)));
    f.db.prepare("UPDATE sessions SET title = ?").run("password=hunter2hunter2 title");
    const directory = mkdtempSync(join(tmpdir(), "rt659-"));
    try {
      f.store.writeProjectDataExport({ type: "project", projectId: id }, join(directory, "x.json"));
      expect.unreachable();
    } catch (error) {
      const { oversize } = error as ProjectDataTransferError;
      expect(oversize?.total).toBe(23);
      expect(oversize?.items).toHaveLength(20);
      expect(oversize?.items[0]).toMatchObject({
        table: "work_events",
        column: "details_json",
        limit: "depth",
        size: 120,
        max: 100,
      });
      expect(JSON.stringify(oversize)).not.toContain("hunter2");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("E3: an older Session over a limit takes writes that do not enlarge it, and one that shortens it", () => {
    const f = fixture();
    const { root, id } = f.project("e3");
    const { session } = f.store.finalizeSession(
      finalizeSessionInputSchema.parse(finalizeInput(root, "e3")) as never,
    ) as unknown as { session: { id: string } };
    f.db.prepare("UPDATE sessions SET summary = ?").run("w".repeat(V + 5));
    f.store.updateSessionTitle({ sessionId: session.id, idempotencyKey: "t", title: "New" } as never);
    f.store.updateSessionMetadata({ sessionId: session.id, changedFilesMode: "merge", changedFiles: ["src/b.ts"] });
    expect(() =>
      f.store.updateSessionSummary({ sessionId: session.id, idempotencyKey: "a", mode: "append", summary: "more" }),
    ).toThrow(/summary would be 2,000,011 characters; the limit is 2,000,000 and it now holds 2,000,005/);
    f.store.updateSessionSummary({ sessionId: session.id, idempotencyKey: "r", mode: "replace", summary: "Short." });
    expect(oracle(f.store.exportProjectData({ type: "project", projectId: id }))).toEqual([]);
  });

  it("E4: provenance alone and a report's sources are held to the value limit, and the depth is an exact 100", () => {
    const f = fixture();
    const { root } = f.project("e4");
    const files = Array.from({ length: 70 }, (_, i) => `src/f${i}.ts`);
    const input = finalizeInput(root, "p", {
      changedFiles: files,
      changedFilesProvenance: files.map((path) => ({
        path,
        sources: ["agent"],
        references: Array.from({ length: 20 }, (_, n) => `${n} ${"cookie:a= \n".repeat(85)}`),
      })),
    });
    expect(() => f.store.finalizeSession(finalizeSessionInputSchema.parse(input) as never)).toThrow(
      /changedFilesProvenance would be/,
    );
    expect(f.db.prepare("SELECT count(*) n FROM sessions").get()).toEqual({ n: 0 });
    const event = (depth: number, key: string) =>
      finalizeInput(root, key, { events: [{ type: "note", summary: "E", details: nested(depth) }] });
    expect(finalizeSessionInputSchema.safeParse(event(100, "ok")).success).toBe(true);
    expect(finalizeSessionInputSchema.safeParse(event(101, "no")).success).toBe(false);
    f.store.finalizeSession(event(100, "ok") as never);
    expect(() => f.store.finalizeSession(event(101, "no") as never)).toThrow(
      /events\[0\]\.details would be 101 levels/,
    );
    f.db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 51400)
      INSERT INTO sessions (id, project_id, idempotency_key, title, summary, work_summary_json, status, execution_status, completed_at, created_at, updated_at, content_updated_at, changed_files_json, changed_files_confirmed, redaction_count, receipt_revision)
      SELECT printf('00000000-0000-4000-8000-%012d', i), project_id, 'k' || i, title, summary, work_summary_json, status, execution_status, completed_at, created_at, updated_at, content_updated_at, changed_files_json, changed_files_confirmed, redaction_count, receipt_revision FROM n, (SELECT * FROM sessions LIMIT 1)`);
    expect(() =>
      f.store.createReportSynthesisRequest({
        idempotencyKey: "r",
        period: "month",
        date: "2026-03-01",
        timeZone: "UTC",
      } as never),
    ).toThrow(/source Sessions would be/);
  }, 60_000);

  it("E5: a stream row past the row limit names its place", () => {
    const f = fixture();
    const { root, id } = f.project("e5");
    f.store.finalizeSession(finalizeSessionInputSchema.parse(finalizeInput(root, "e5")) as never);
    const bundle = f.store.exportProjectData({ type: "project", projectId: id });
    (bundle.tables.sessions[0] as unknown as Record<string, unknown>).summary = "x".repeat(R + 1);
    const directory = mkdtempSync(join(tmpdir(), "rt659-"));
    try {
      writeFileSync(join(directory, "a.json"), JSON.stringify(bundle));
      expect(() =>
        readProjectDataImportFile(join(directory, "a.json"), { envelope: "bundle", spillPath: join(directory, "s") }),
      ).toThrow(/tables\.sessions\[0\] .*32 MiB/);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("E6: exactly the limit is stored, exported and imported; one more is refused; astral text counts two units", () => {
    for (const unit of ["w", "\u{1f600}"]) {
      const f = fixture();
      const { root, id } = f.project("e6");
      const { session } = f.store.finalizeSession(
        finalizeSessionInputSchema.parse(finalizeInput(root, "e6")) as never,
      ) as unknown as { session: { id: string } };
      f.db.prepare("UPDATE sessions SET summary = ?").run(textOf(unit, V - 12));
      const append = (key: string, summary: string) =>
        f.store.updateSessionSummary({ sessionId: session.id, idempotencyKey: key, mode: "append", summary });
      expect(() => append("over", "0123456789A")).toThrow(/summary would be 2,000,001 characters/);
      append("fits", "0123456789");
      const bundle = f.store.exportProjectData({ type: "project", projectId: id });
      expect((bundle.tables.sessions[0] as unknown as { summary: string }).summary).toHaveLength(V);
      const directory = mkdtempSync(join(tmpdir(), "rt659-"));
      f.store.writeProjectDataExport({ type: "project", projectId: id }, join(directory, "x.json"));
      rmSync(directory, { recursive: true, force: true });
      for (const path of IMPORT_PATHS) importInto(path, bundle);
    }
  }, 60_000);

  it("E7: an export measures the masked row, which is what an import reads", () => {
    const f = fixture();
    const { root, id } = f.project("e7");
    f.store.finalizeSession(finalizeSessionInputSchema.parse(finalizeInput(root, "e7")) as never);
    f.db.prepare("UPDATE sessions SET summary = ?").run("cookie:a=\n".repeat(80_000));
    const directory = mkdtempSync(join(tmpdir(), "rt659-"));
    try {
      f.store.writeProjectDataExport({ type: "project", projectId: id }, join(directory, "x.json"));
      expect.unreachable();
    } catch (error) {
      expect((error as ProjectDataTransferError).oversize?.items[0]).toMatchObject({
        column: "summary",
        limit: "length",
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("E8: details of any depth are refused in linear time with a message, not a stack error", () => {
    for (const depth of [5_000, 180_000, 700_000]) {
      const text = JSON.stringify(
        finalizeInput("/tmp/x", "deep", { events: [{ type: "note", summary: "E", details: { n: "@@" } }] }),
      ).replace('"@@"', `${"[".repeat(depth)}${"]".repeat(depth)}`);
      const input = JSON.parse(text) as unknown;
      const started = performance.now();
      const parsed = finalizeSessionInputSchema.safeParse(input);
      const took = performance.now() - started;
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues[0]).toMatchObject({
        path: ["events", 0, "details"],
        message: expect.stringMatching(/nest deeper than 100/),
      });
      expect(took).toBeLessThan(1_000);
    }
    const wide = { n: Array.from({ length: 300_000 }, () => [1]) };
    const started = performance.now();
    expect(
      finalizeSessionInputSchema.safeParse(
        finalizeInput("/tmp/x", "wide", { events: [{ type: "note", summary: "E", details: wide }] }),
      ).success,
    ).toBe(true);
    console.log("WIDE ms", Math.round(performance.now() - started));
  });

  it("E9: a file row past the row limit is refused by both paths though masking would shrink it", () => {
    const f = fixture();
    const { root, id } = f.project("e9");
    f.store.finalizeSession(finalizeSessionInputSchema.parse(finalizeInput(root, "e9")) as never);
    const bundle = f.store.exportProjectData({ type: "project", projectId: id });
    const row = bundle.tables.sessions[0] as unknown as Record<string, unknown>;
    for (const column of ["summary", "title", "agent_client"]) row[column] = `cookie:a=${"\u0002".repeat(V - 20)}`;
    const answers = IMPORT_PATHS.map((path) => {
      try {
        importInto(path, bundle);
        return "accepted";
      } catch (error) {
        return (error as Error).message;
      }
    });
    expect(answers[0]).toMatch(/tables\.sessions\[0\] .*32 MiB/);
    expect(answers[1]).toBe(answers[0]);
  }, 60_000);

  it("E10: a write that takes the whole row past the row limit is refused though every value fits", () => {
    const f = fixture();
    const { root, id } = f.project("e10");
    const { session } = f.store.finalizeSession(
      finalizeSessionInputSchema.parse(finalizeInput(root, "e10")) as never,
    ) as unknown as { session: { id: string } };
    seed(f, session.id, random(3), false, true);
    // About 60,000 bytes at most are left; 19,000 control characters are 114,000 bytes of JSON.
    const append = () =>
      f.store.updateSessionSummary({
        sessionId: session.id,
        idempotencyKey: "a",
        mode: "append",
        summary: `x${"\u0001".repeat(19_000)}x`,
      });
    expect(append).toThrow(/^The Session would be [\d,]+ bytes; the limit is 33,554,432/);
    expect(oracle(f.store.exportProjectData({ type: "project", projectId: id }))).toEqual([]);
  }, 60_000);
});
```

### `tests/server/rt659-answers.test.ts`（原型）

起點也有一份相同的檔案，只是第一個測試拿掉了兩行 `expect`，用來印出現況。

```ts
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BackupWorkerClient } from "../../apps/server/src/backup-worker-client.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

let root: string;
let store: WorkIntelligenceStore;
let worker: BackupWorkerClient;
let server: ReturnType<typeof createServer>;
let url: string;
let projectRoot: string;

beforeEach(async () => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "rt659-api-")));
  projectRoot = join(root, "project");
  mkdirSync(projectRoot);
  const path = join(root, "source.sqlite");
  store = new WorkIntelligenceStore(path);
  store.updateProject(store.addProject("Answers", projectRoot).id, { status: "tracked" });
  worker = new BackupWorkerClient(path);
  server = createServer(createApiHandler(store, { backgroundStore: worker }));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterEach(async () => {
  await new Promise<void>((done) => server.close(() => done()));
  await worker.close();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

async function send(path: string, body: string, language = "zh-TW") {
  const response = await fetch(url + path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-work-intelligence-locale": language },
    body,
  });
  return { status: response.status, body: (await response.json()) as { code?: string; error?: string } };
}
const finalize = (details: string) =>
  `{"projectRoot":${JSON.stringify(projectRoot)},"idempotencyKey":"k","title":"T","summary":"S","changedFiles":[],"verification":{"status":"passed"},"events":[{"type":"note","summary":"E","details":{"n":${details}}}]}`;

describe("rt659 answers over REST", () => {
  it("details of 5,000 and 600,000 levels are a 400 that names the field, and nothing is stored", async () => {
    for (const depth of [101, 5_000, 600_000]) {
      const answer = await send("/api/work/finalize", finalize("[".repeat(depth) + "]".repeat(depth)));
      console.log("DEPTH", depth, answer.status, JSON.stringify(answer.body).slice(0, 260));
      expect(answer.status).toBe(400);
      expect(JSON.stringify(answer.body)).toContain("nest deeper than 100");
    }
  });
  it("details over the value limit after masking are a 413 with the size, the limit and what to do", async () => {
    const answer = await send("/api/work/finalize", finalize(JSON.stringify("cookie:a=\n".repeat(130_000))));
    console.log("SIZE", answer.status, JSON.stringify(answer.body));
    expect(answer.status).toBe(413);
    expect(answer.body.error).toMatch(
      /^events\[0\]\.details would be [\d,]+ characters; the limit is 2,000,000\. Nothing was stored\./,
    );
  });
  it("an export refused for its values lists them through the background process, in both languages", async () => {
    store.finalizeSession({ projectRoot, idempotencyKey: "a", title: "Long one", summary: "S" });
    const db = new DatabaseSync(join(root, "source.sqlite"));
    db.prepare("UPDATE sessions SET summary = ?").run("w".repeat(2_000_005));
    db.close();
    const answer = await send("/api/export", JSON.stringify({ scope: "all" }));
    console.log("EXPORT", answer.status, answer.body.error);
    expect(answer).toMatchObject({ status: 413, body: { code: "payload_too_large" } });
    expect(answer.body.error).toContain("「Long one」 sessions.summary：2,000,005 字元（上限 2,000,000）");
    const english = await send("/api/export", JSON.stringify({ scope: "all" }), "en-US");
    console.log("EXPORT", english.body.error);
    expect(english.body.error).toContain("sessions.summary: 2,000,005 characters (limit 2,000,000)");
    const target = join(root, "x.json");
    await expect(worker.exportProjectData({ type: "all" }, target)).rejects.toMatchObject({
      limit: "values",
      oversize: { total: 1 },
    });
    expect(existsSync(target)).toBe(false);
  });
});
```

### `tests/mcp/rt659-answers.test.ts`（原型）

```ts
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

it("rt659: an Agent is told the field, the size, the limit and what to do, and can send the call again", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rt659-mcp-")));
  const projectRoot = join(root, "project");
  mkdirSync(projectRoot);
  const store = new WorkIntelligenceStore(":memory:");
  store.updateProject(store.addProject("Answers", projectRoot).id, { status: "tracked" });
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "rt659", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  const call = async (operation: string, args: Record<string, unknown>) => {
    for (const tool of (await client.listTools()).tools) {
      const result = (await client.callTool({ name: tool.name, arguments: { operation, arguments: args } })) as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
      const text = result.content[0]!.text;
      if (!/operation/i.test(text.slice(0, 200)) || !result.isError) return { isError: result.isError, text };
    }
    throw new Error("no dispatcher");
  };
  const finalize = (details: unknown) =>
    call("work_finalize_session", {
      projectRoot,
      idempotencyKey: "k",
      title: "T",
      summary: "S",
      changedFiles: [],
      verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      events: [{ type: "note", summary: "E", details }],
    });
  try {
    for (const depth of [101, 5_000]) {
      const deep = await finalize({ n: JSON.parse("[".repeat(depth) + "]".repeat(depth)) as unknown });
      console.log("MCP DEPTH", depth, deep.isError, deep.text.slice(0, 400));
      expect(deep.isError).toBe(true);
    }
    const large = await finalize({ log: "cookie:a=\n".repeat(120_000) });
    console.log("MCP SIZE", large.isError, large.text.slice(0, 600));
    expect(large.isError).toBe(true);
    expect(JSON.parse(large.text)).toMatchObject({
      code: "stored_value_too_large",
      field: "events[0].details",
      limit: 2_000_000,
    });
    const again = await finalize({ log: "short" });
    expect(JSON.parse(again.text)).toMatchObject({ outcome: "finalized", duplicate: false });
    const id = (
      store as unknown as { db: { prepare(sql: string): { get(): { id: string }; run(value: string): void } } }
    ).db;
    const sessionId = id.prepare("SELECT id FROM sessions").get().id;
    id.prepare("UPDATE sessions SET summary = ?").run("w".repeat(1_999_990));
    const append = await call("work_update_session_summary", {
      sessionId,
      idempotencyKey: "a",
      mode: "append",
      summary: "More than fits.",
    });
    console.log("MCP APPEND", append.isError, append.text.slice(0, 600));
    expect(JSON.parse(append.text)).toMatchObject({
      code: "stored_value_too_large",
      field: "summary",
      size: 2_000_007,
      stored: 1_999_990,
    });
  } finally {
    await client.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
```

### `tests/rt659/base-counterexamples.test.ts`（起點）

```ts
import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import {
  finalizeSessionInputSchema,
  updateSessionMetadataInputSchema,
  createReportSynthesisRequestInputSchema,
} from "../../packages/schema/src/index.js";
import { redactText } from "../../packages/storage/src/secret-redaction.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { copyRows, fixture } from "../helpers/repro-fixture.js";

const BODY = 1_500_000;
const fits = (value: unknown) => expect(Buffer.byteLength(JSON.stringify(value))).toBeLessThanOrEqual(BODY);
function base(root: string, key: string) {
  return {
    projectRoot: root, idempotencyKey: key, title: "Synthetic", summary: "Synthetic.",
    completedAt: "2026-03-01T00:00:00.000Z", changedFiles: ["src/a.ts"], verification: { status: "passed" as const },
  };
}
function roundTrip(store: WorkIntelligenceStore, id: string) {
  const bundle = store.exportProjectData({ type: "project", projectId: id });
  return IMPORT_PATHS.map((path) => {
    const to = new WorkIntelligenceStore(":memory:");
    try { importThrough(path, to, bundle); return "ok"; } catch (e) { return String((e as Error).message).slice(0, 160); }
    finally { to.close(); }
  });
}

describe("rt659 on the base", () => {
  it("mask amplification", () => {
    for (const unit of ["token=abcdefgh ", "cookie:a=\n", "secret: abcdefgh\n"]) {
      const text = unit.repeat(2000).slice(0, 20_000);
      console.log("AMP", JSON.stringify(unit), (redactText(text).value.length / text.length).toFixed(2));
    }
  });
  it("C1 details of one finalize, masked, pass V", () => {
    const f = fixture(); const { root, id } = f.project("c1");
    const input = { ...base(root, "c1"), events: [{ type: "note", summary: "s", details: { log: "cookie:a=\n".repeat(130_000) } }] };
    fits(input);
    f.store.finalizeSession(finalizeSessionInputSchema.parse(input) as never);
    const n = f.db.prepare("SELECT max(length(details_json)) n FROM work_events").get();
    console.log("C1", n, roundTrip(f.store, id));
  });
  it("C1b details of one finalize, numbers, pass V (REST body)", () => {
    const f = fixture(); const { root, id } = f.project("c1b");
    const text = JSON.stringify({ ...base(root, "c1b"), events: [{ type: "note", summary: "s", details: { n: "@@" } }] }).replace('"@@"', `[${Array(290_000).fill("1e20").join(",")}]`);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(BODY);
    f.store.finalizeSession(finalizeSessionInputSchema.parse(JSON.parse(text)) as never);
    console.log("C1b", f.db.prepare("SELECT max(length(details_json)) n FROM work_events").get(), roundTrip(f.store, id));
  });
  it("C2 provenance references in one finalize pass V", () => {
    const f = fixture(); const { root, id } = f.project("c2");
    const files = Array.from({ length: 70 }, (_, i) => `src/f${i}.ts`);
    const provenance = files.map((path) => ({ path, sources: ["agent"], references: Array.from({ length: 20 }, (_, r) => `${r} ` + "cookie:a= \n".repeat(85)) }));
    const input = { ...base(root, "c2"), changedFiles: files, changedFilesProvenance: provenance };
    fits(input);
    f.store.finalizeSession(finalizeSessionInputSchema.parse(input) as never);
    console.log("C2", f.db.prepare("SELECT max(length(changed_files_provenance_json)) n FROM sessions").get(), roundTrip(f.store, id));
  });
  it("C2b provenance and file changes accumulate by merge", () => {
    const f = fixture(); const { root, id } = f.project("c2b");
    const r = f.store.finalizeSession(finalizeSessionInputSchema.parse(base(root, "c2b")) as never) as never as { session: { id: string } };
    for (let k = 0; k < 9; k += 1) {
      const input = { sessionId: r.session.id, changedFilesMode: "merge", changedFiles: ["src/a.ts"],
        changedFilesProvenance: [{ path: "src/a.ts", sources: ["agent"], references: Array.from({ length: 20 }, (_, i) => `${k}-${i} ` + "r".repeat(980)) }] };
      f.store.updateSessionMetadata(updateSessionMetadataInputSchema.parse(input) as never);
    }
    console.log("C2b refs", f.db.prepare("SELECT json_array_length(changed_files_provenance_json,'$[0].references') n, length(changed_files_provenance_json) l FROM sessions").get());
    for (let k = 0; k < 6; k += 1)
      f.store.updateSessionMetadata(updateSessionMetadataInputSchema.parse({ sessionId: r.session.id, changedFilesMode: "merge",
        changedFileChanges: Array.from({ length: 200 }, (_, i) => ({ path: `n${k}-${i}/${"y".repeat(970)}.ts`, previousPath: `o${k}-${i}/${"y".repeat(970)}.ts`, status: "renamed" })) }) as never);
    console.log("C2b changes", f.db.prepare("SELECT length(changed_files_json) f, length(changed_file_changes_json) c FROM sessions").get(), roundTrip(f.store, id));
  });
  it("C3 a report request over many Sessions passes V", () => {
    const f = fixture(); const { root } = f.project("c3");
    f.finalize({ root }, "c3", { completedAt: "2026-03-01T00:00:00.000Z", files: [] });
    const add = copyRows(f.db, "sessions", f.db.prepare("SELECT * FROM sessions").get() as Record<string, unknown>);
    f.db.exec("BEGIN");
    for (let i = 0; i < 51_300; i += 1) add({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, idempotency_key: `k${i}` });
    f.db.exec("COMMIT");
    const r = f.store.createReportSynthesisRequest(createReportSynthesisRequestInputSchema.parse({ idempotencyKey: "r1", period: "month", date: "2026-03-01", timeZone: "UTC" }) as never);
    console.log("C3", (r as { outcome: string }).outcome, f.db.prepare("SELECT length(source_session_ids_json) n FROM report_synthesis_requests").get());
    const bundle = f.store.exportProjectData({ type: "all" });
    const to = new WorkIntelligenceStore(":memory:");
    try { importThrough("bundle", to, bundle); console.log("C3 imported"); } catch (e) { console.log("C3", String((e as Error).message).slice(0, 200)); } finally { to.close(); }
  }, 100_000);
  it("C4 a row whose every value is within V passes R", () => {
    const f = fixture(); const { root, id } = f.project("c4");
    const c = "\u6f22"; const V = 2_000_000;
    const r = f.store.finalizeSession(finalizeSessionInputSchema.parse(base(root, "c4")) as never) as never as { session: { id: string } };
    const sessionId = r.session.id;
    const maxLen = () => f.db.prepare("SELECT length(summary) s, length(changed_files_json) f, length(changed_files_provenance_json) p, length(changed_file_changes_json) c, length(work_summary_json) w, length(verification_json) v FROM sessions").get() as Record<string, number>;
    // summary: control characters are one character each and six bytes in JSON
    for (let k = 0; k < 99; k += 1) f.store.updateSessionSummary({ sessionId, idempotencyKey: `s${k}`, mode: "append", summary: "x" + "\u0001".repeat(19_990) + "x" });
    let k = 0;
    while (maxLen().f < V - 205_000) { f.store.updateSessionMetadata(updateSessionMetadataInputSchema.parse({ sessionId, changedFilesMode: "merge", changedFiles: Array.from({ length: 200 }, (_, i) => `${k}-${i}/${c.repeat(980)}`) }) as never); k += 1; }
    const files = JSON.parse((f.db.prepare("SELECT changed_files_json j FROM sessions").get() as { j: string }).j) as string[];
    let j = 0;
    while (maxLen().c < V - 210_000) { f.store.updateSessionMetadata(updateSessionMetadataInputSchema.parse({ sessionId, changedFilesMode: "merge", changedFileChanges: files.slice(j, j + 200).map((path) => ({ path, status: "modified" })) }) as never); j += 200; }
    let q = 0;
    while (maxLen().p < V - 210_000) { f.store.updateSessionMetadata(updateSessionMetadataInputSchema.parse({ sessionId, changedFilesMode: "merge", changedFilesProvenance: Array.from({ length: 10 }, (_, i) => ({ path: files[i]!, sources: ["agent"], references: Array.from({ length: 20 }, (_, n) => `${q}-${n} ${c.repeat(980)}`) })) }) as never); q += 1; }
    const w = "x" + "\u0001".repeat(3_998) + "x";
    f.store.updateSessionWorkSummary({ sessionId, idempotencyKey: "w", workSummary: { outcomes: Array(20).fill(w), scope: Array(20).fill(w), decisions: Array(20).fill(w), verification: [], nextSteps: [] } } as never);
    const bundle = f.store.exportProjectData({ type: "project", projectId: id });
    console.log("C4", maxLen(), "row bytes", Buffer.byteLength(JSON.stringify(bundle.tables.sessions[0])), 32 * 1024 * 1024, roundTrip(f.store, id));
  }, 110_000);
});
```

### `tests/rt659/v4.test.ts`（起點）

```ts
import { expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { fixture } from "../helpers/repro-fixture.js";
it("V4: 200,000 rows in all import, 200,001 do not", () => {
  const f = fixture(); const { root, id } = f.project("v4");
  f.finalize({ root }, "v4", { completedAt: "2026-03-01T00:00:00.000Z", files: [] });
  const bundle = f.store.exportProjectData({ type: "project", projectId: id });
  const tables = bundle.tables as unknown as Record<string, Array<Record<string, unknown>>>;
  const others = Object.entries(tables).reduce((n, [t, r]) => n + (t === "work_events" ? 0 : r.length), 0);
  const template = tables.work_events![0]!;
  for (const total of [200_000, 200_001]) for (const path of IMPORT_PATHS) {
    tables.work_events = Array.from({ length: total - others }, (_, i) => ({ ...template, id: `e-${i}` }));
    const to = new WorkIntelligenceStore(":memory:");
    let answer = "ok"; try { importThrough(path, to, bundle); } catch (e) { answer = (e as Error).message; } finally { to.close(); }
    console.log("V4", total, path, answer);
    expect(answer === "ok").toBe(total === 200_000);
  }
}, 100_000);
```

## 四問

- **根因**：三個上限只有匯入知道，寫入與匯出沒有用同一把尺。匯入內部也有兩種量法。
- **同類**：全表盤點後多找到報告來源清單、依據、檔案變更、單次結案的 details，以及整列大小，都用同一個函式收掉。
- **公式**：`over(row)` 一個集合。寫入比較前後，匯出取聯集，匯入要求為空。
- **有沒有動測試**：原型沒有改任何既有測試。實作時要改兩條的預期文字，並改寫 open 測試，理由如上。

## 同類

`git grep -nE "MAX_PROJECT_DATA|2_000_000|MAX_JSON_DEPTH|appendSummary|mergeChangedFiles|SELECT \*" cc89b549 -- packages apps`

| 命中 | 分類 |
| --- | --- |
| `apps/server/src/http.ts` 9、45、51 | 匯出（列數訊息） |
| `project-data-export-stream.ts` 4、57 | 匯出 |
| `project-data-import-stream.ts` 10、143、569 | 匯入 |
| `packages/schema/src/index.ts` 84、2297、2311、2315、2319、2321、3029 | 匯入 |
| `project-data-stored-lists.ts` 18、307 | 匯入 |
| `packages/core/src/index.ts` 5255 | 列數常數定義 |
| `session-record-codecs.ts` 462；`session-record-service.ts` 56、715 | 寫入（合併） |
| `SELECT *`：agent-review 710、1664、1784；attention 404；diagram 204、216、258；knowledge-page 1723、1728；outstanding-cleanup 657、1045、1109；session-decision 364、394；session-record 1802、1814、1848；store 2441；hotspot 343；related-work 79 | 讀取，或寫入前的讀取，不會讓值變大 |
| `schema-migrations.ts` 1873 | 升級複製，不能拒絕 |
| `knowledge-page-search.ts` 47、`window-registry.ts` 336 | 只是數字 `12_000_000` 碰巧符合，無關 |
| 其餘 | 效能腳本與基準檔 |

`MAX_JSON_DEPTH` 與 `appendSummary` 沒有命中；實際名稱是 `MAX_STORED_JSON_DEPTH` 與 `updateSessionSummary`。

## 主張分級

- **已證實（實際執行）**：
  - 起點的反例 C1–C4，以及 REST 5,000 層回 500。
  - 終版原型的 520 段歷史與 1,000 個檔。
  - 終版的 REST、MCP 測試與讀取量檢查。
  - 匯出成本、V4 的邊界。
- **原型改動前證實**：
  - 其餘 14 個錯版。
  - 27 個既有儲存測試檔共 445 條、型別檢查。結案檢查改動後，只重跑 14 個結案、讀取量、摘要相關的檔案共 138 條，加上儲存套件的型別與 lint。
- **推論**：純產品寫入的整列上限約 32.3 MB；表中「遠低於 V」的入口是由輸入上限推算，沒有逐一做滿。
- **估計**：舊 details 維護指令的工作量。

## 反例嘗試

沒有打破最終規格的嘗試：
- 剛好 V、V+1，單字元與代理對。
- 99、100、101、105、5,000、180,000、700,000 層。
- 控制字元、引號、反斜線、組合字、會被遮蔽的文字。
- 跳過輸入檢查，直接呼叫儲存層。
- 舊超限 Session 改標題、加檔案、附加、縮短。
- 剩不到 60 KB 就到 R 的列再附加。
- 匯出目標已有檔案；超限超過 20 筆；標題含密碼。
- 被拒後用同一個 key 重送。

## 與前例的差異

#733（`3925b5d3`）的做法是寫檔時累加列數，一超過就停。這次沿用它的錯誤碼、413、不留檔與單一文字來源，有兩點不同：
- 找到第一筆超限後繼續掃完、但不再寫檔，才能一次列出全部。
- 同一個量法也用在寫入端。#733 的提交說明明列「單值、單列、JSON 深度」不在範圍內，正是這次補的部分。

## 前例搜尋紀錄

- `git log --grep='#733\|#659\|#675\|#655'`，讀了 `3925b5d3` 的說明與檔案清單。
- `git log -S`：
  - 深度檢查來自 `97bf04dd`。
  - 單值上限相關最早到 `cce9638c`，`47c4b603` 登記了 V3–V5。
  - 32 MiB 單列上限來自 `efbd48fa`（#370 串流匯入）。
- 沒有做外部搜尋。

## 未查

- 完整測試、e2e、Windows 都沒跑。
- CLI 匯出被拒的整段流程、網頁上長清單的顯示都沒實測。
- 變更檔案清單超長時，畫面有沒有縮短的入口沒有查。
- `db:redact` 或升級把值改長到超限只做了推論，沒有反例。匯出會列出它們。
- `S/` 與 `redesign/` 的研究檔讀不到。

有一項沒照任務書：終版 520 段與 1,000 檔分 4 份同時跑，花了約 5 分鐘，超過單一指令兩分鐘的規定。總時間約 45 分鐘，在 120 分鐘內。

原型留在本容器的 `/home/user/proto`，起點測試在 `/home/user/base`，錯版用的是 `/home/user/mut`、`mut2`、`mut3`。都沒有提交，容器回收後就會消失。
