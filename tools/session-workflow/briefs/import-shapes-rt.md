# 匯入欄位形狀檢查 紅隊報告
設計結論：H 1 M 3 L 4

**建議先修 H1 再收。** 「任何產品版本匯出的檔全部通過」不成立，反例由真實舊版程式產生。M1 也是這次改動擴大的，應一起修。M2、M3、L1、L2、L4 在基準就有，但 M2、M3、L1 表示「形狀對 ⟹ 讀得動」還不成立。

產品程式沒有改、沒有推送。下面的修法只在暫存副本試過。

**重現方式**：把下面這段存成 `tests/storage/rt-min.test.ts`，在 `efd7f660` 和 `91af0f6f` 各跑一次：

`npx vitest run --root . --config packages/storage/vitest.config.ts tests/storage/rt-min.test.ts --disableConsoleIntercept`

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { seedProjectDataWorld } from "./project-data-world.js";
const { store: source } = seedProjectDataWorld(mkdtempSync(join(tmpdir(), "rt-")));
const file: any = source.exportProjectData({ type: "all" });
function load(label: string, edit: (t: any, b: any) => void, use?: (s: any, t: any) => unknown) {
  for (const path of IMPORT_PATHS) {
    const bundle = structuredClone(file); edit(bundle.tables, bundle);
    const store: any = new WorkIntelligenceStore(":memory:");
    try {
      importThrough(path, store, bundle);
      for (const p of store.listProjects()) store.updateProject(p.id, { status: "tracked" });
      console.log(label, path, "OK", JSON.stringify(use?.(store, bundle.tables))?.slice(0, 60));
    } catch (e: any) { console.log(label, path, e.code ?? "THROW", e.message.slice(0, 110)); }
  }
}
it("minimal", () => {
  load("H1", (t) => (t.session_work_summary_updates[0].work_summary_json = '{"decisions":[{"text":"a","origin":"user_requested"}]}'));
  load("M1", (t, b) => { b.schemaVersion = 99; t.knowledge[0].tags_json = "{}"; });
  for (const c of ["changed_files_provenance_json", "changed_file_changes_json"])
    load(`M2 ${c}`, (t) => t.sessions.forEach((s: any) => (s[c] = "null")), (s, t) =>
      s.updateSessionMetadata({ sessionId: t.sessions[0].id, changedFilesMode: "merge", changedFiles: ["b.ts"] }));
  load("M3", (t) => t.knowledge_pages.forEach((p: any) => (p.sections_json = '[{"heading":"a","content":"b"}]')),
    (s, t) => t.sessions.map((x: any) => s.getSessionVoidImpact(x.id)));
  load("L1", (t) => t.knowledge_audit.forEach((a: any) => (a.changed_fields_json = '["$x"]')),
    (s, t) => t.knowledge.map((k: any) => s.getKnowledgeHistory({ knowledgeId: k.id, view: "changes" })));
});
```

| | 新版 `efd7f660` | 基準 `91af0f6f` | 副本修法後 |
|---|---|---|---|
| H1 | 兩條路徑都 `invalid_input` | 收 | 收 |
| M1 | 整檔 `unsupported_schema`，串流 `invalid_input` | 兩邊都 `unsupported_schema` | 兩邊都 `unsupported_schema` |
| M2 | `current.changedFilesProvenance`／`changedFileChanges is not iterable` | 同左 | 正常 |
| M3 | `Cannot read properties of undefined (reading 'some')` | 同左 | 正常 |
| L1 | `bad JSON path: '$x'` | 同左 | 正常 |

### H1 太嚴：舊版的工作摘要更新紀錄讓整份檔被拒
- **輸出**：`匯入檔格式錯誤：tables.session_work_summary_updates[0].work_summary_json 不是有效的工作摘要：必須是物件，outcomes、scope、decisions、verification、nextSteps 若有就是文字清單。`
- **真實舊版重現**：用各版本自己的程式寫一筆帶決策的摘要更新，再匯出。

| 來源 | 基準 | 新版 |
|---|---|---|
| 1.6.40、1.6.75、1.6.100、1.7.12、1.7.36 的匯出檔 | 收 | 兩條路徑都拒 |
| 1.4.0 到 1.7.36（共 7 版）的資料庫，由新版升級後再由新版匯出 | 收 | 新版拒收自己匯出的檔 |

- **影響**：在這些版本用決策更新過工作摘要的人，備份和換機檔會匯不進來。
- **原因**：這一欄存的是「請求原文」，不是摘要。舊版寫入 `decisions:[{text, origin}]`（1.7.36 `session-record-service.ts:778-789`）。現在唯一的讀者 `readUpdateLogEntry` 只取文字的雜湊，或讀 `{"wiUpdateLog":2,…}`，不需要摘要形狀。
- **為什麼測試沒抓到**：測試檔的 `WORK_SUMMARY.refused` 把 `{"decisions":[{"text":"a"}]}` 列為「應拒絕」，並套到這一欄。樣本檔這一欄只有 `"{}"`。
- **最小改法**：這一欄改用自己的形狀「物件或 null」，改正那條測試期望，再加一份由舊版寫出、含決策的樣本。改後上表的檔全部可以匯入（1.4.0、1.6.0 的匯出檔本來就低於支援版本，仍回 `unsupported_schema`）。

### M1 兩條路徑對版本不支援的檔回不同錯誤
- **輸出**：見上表。真實的 1.4.0、1.6.0 匯出檔在新版也會發生：串流說「資料形狀錯」，整檔說「版本不支援」；基準兩邊都說版本不支援。
- **範圍**：兩兩組合的錯誤檔裡，錯誤碼不同的從基準 2 組增加到 8 組。
- **影響**：檔案來自較新版本時，串流使用者看到的是「檔案壞了」，而不是「請先更新」。
- **原因**：串流的 `validate()` 最後才檢查版本。基準只有章節欄會這樣，這次擴大到所有形狀檢查的欄位。
- **最小改法**：兩條路徑都先讀 `bundle.schemaVersion`，再看其他內容。改後錯誤碼不同為 0 組。
- **仍存在**：訊息不同 16 組（基準 3 組），都是同一個錯誤碼，只是先報哪個錯不同。這部分沒有修。

### M2 `changed_files_provenance_json`、`changed_file_changes_json` 是 JSON null 時會出錯
- **儲存層**：匯入成功，之後合併檔案清單時失敗，見上表。
- **網頁元件測試**：把 `ChangedFileList.vue` 用 `createSSRApp` 加 `renderToString` 渲染，`session` 的欄位給 `null`：
  - 來源欄為 null：`Cannot read properties of null (reading 'find')`
  - 變更欄為 null：`Cannot read properties of null (reading 'map')`
  - `getSessionById` 確實把 null 原樣回傳。
- **推薦第一種做法**：

| 做法 | 新匯入的檔 | 資料庫裡已有的 null | 代價 |
|---|---|---|---|
| **讀取端當成沒有** | 可用 | 可用 | 改 `stored-json.ts` 一行：`JSON.parse(value) ?? fallback` |
| 匯入時改存 SQL NULL | 做不到，兩欄都是 `NOT NULL DEFAULT '[]'` | 救不到 | 要改存 `'[]'` |
| 拒絕 | 擋掉基準收得下的檔 | 救不到 | 可能擋舊檔 |

- `metadata-backfill-service.ts` 已在自己那裡防過同一件事（註解寫明 legacy 列可能是 null），根因修好後那段可以刪。`context-recall-service`、`metadata-backfill-service`、`report-synthesis-service` 各有一份相同的 `parseJson`，建議併成一份。

### M3 太鬆：知識頁章節缺 `sourceSessionIds` 時，作廢影響查詢壞掉
- **輸出**：見上表。REST `GET /api/sessions/:id/void-impact` 回 500。
- **原因**：形狀把這個欄位設為選填，但 `knowledge-page-service.ts:1538` 等處直接使用它。
- **最小改法**：`parseStoredSections` 缺欄時補 `[]`。我也試過改成必填，會讓 19 個既有測試變紅（樣本就缺這欄），所以不建議。

### L1 太鬆：`changed_fields_json` 含特殊字串時，知識歷史失敗
- **輸出**：`""`、`"$x"`、`"\u0000"` 都會讓 `changes` 檢視丟 `bad JSON path`。已知版本不會寫出這種值。
- **最小改法**：`changedValuesSql` 改成比對快照自己的鍵，不把欄名當 JSON 路徑。改後 199 個知識歷史相關測試全過。

### L2 時間錯誤訊息會印出檔案裡的原值
- **重現**：把 `knowledge[1].created_at` 設成假憑證 `ghp_…`，兩條路徑的訊息都原樣印出。
- **範圍**：這是基準就有的時間檢查。新的形狀訊息只有表、列、欄，沒有洩漏。
- **最小改法**：印出前先遮蔽，或只印長度。

### L3 測試缺口：我的 18 個錯版有 6 個沒被抓到
- **沒紅的**：
  - 驗證結果的 `summary` 不檢查
  - 知識快照的 `appliesTo` 不檢查
  - 知識快照的 `references` 不檢查
  - 審查結果的 `knowledgeOutcome` 不檢查
  - 慣例撤回的 `by` 不檢查
  - 串流改成回報最後一個錯，而不是第一個
- **有紅的 12 個**：
  - 內容放寬：清單放寬、來源 `references`、`previousPath`、`gaps`、審查頁 `reasons`、`applies_to` 上限
  - 流程錯誤：只查第一欄、列號固定為 0、遮蔽前檢查、讀不懂的 JSON 放行
  - 訊息文字換掉
  - 章節來源改必填（這是我試的修法，不是錯版）
- **最小改法**：`CASES` 補五個值，另加一個「同表兩列都錯」的案例。
- **範圍**：沒紅的 6 個跑過 6 個相關測試檔、共 182 個測試。更大範圍的一輪因負載出現不可靠的失敗，沒有採用。

### L4 報告段落不合現行規則時顯示「找不到」
- **輸出**：空標題、過長或引用未知來源的段落，匯入後在排版和歷史端點回 404 `Report source is unavailable.`，把「讀不懂」說成「沒有」。
- **範圍**：抽查 1.4.0、1.5.3、1.6.40、1.7.12 的寫入規則，與現行段落規則相符，所以沒找到受影響的正常舊檔。
- **最小改法**：格式不合時改回獨立的錯誤碼。

## 四問
1. **是不是根因？** H1 的根因是把「請求紀錄」當成「摘要」，修形狀表即可。M2、M3 的根因在讀取端，只收緊匯入救不到已存在的資料。
2. **找過別處同類嗎？**
   - 用 7 個舊版的真實資料逐欄單獨檢查，涵蓋 41 欄中的 36 欄，被誤拒的只有 H1 那一欄。
   - `grep "function parseJson"`：4 份同款加 1 份不同用途，處理見 M2。
   - `grep "sourceSessionIds"`：頁面服務裡有多處假設清單存在，由 `parseStoredSections` 一處補齊。
3. **能不能寫成公式？** 可以：`accept(file) ⟺ version ∈ [31, 83] ∧ ∀ r,c: shape(c)(stored(r)[c])`，再加上 `shape(c) ⊇ ⋃ᵥ written(v,c)` 與 `shape(c) ⊆ readable(c)`。H1 違反前一個包含關係，M2、M3、L1 違反後一個。空清單、單筆、101 層巢狀、超長值都試過。
4. **有沒有為了通過而改測試？** 我沒有改任何既有測試。實作者那條「拒絕決策物件」的期望是錯的，修 H1 時必須改，理由是舊版確實寫過這種值。

## 規則層級
| 規則 | 層級 | 不能再往上的原因 |
|---|---|---|
| 每欄都有形狀（型別保證） | 數學式 | — |
| 任一不合就零寫入 | 數學式 | — |
| 版本先判 | 數學式（區間） | — |
| 各欄的形狀內容 | 一般程式碼（結構描述） | 來自歷史寫入者的集合，只能列舉 |
| 先報哪個錯 | 一般程式碼 | 串流不能回頭看前面的列；要一致得先定義全序 |

**分支與行數**（分支 = 1 + 判斷數）：

| 函式 | 基準 | 新版 | 副本修法 |
|---|---|---|---|
| `storedRowIssue` | 14 / 32 行 | 5 / 18 行 | 同新版 |
| `hasShape` | 3 / 8 行 | 2 / 7 行 | 同新版 |
| `jsonShapeIssue` | 無 | 2 / 6 行 | 同新版 |
| 串流 `validate` | 13 / 47 行 | 13 / 47 行 | 13 / 47 行 |
| `validateUnchecked` | 4 / 33 行 | 4 / 33 行 | 4 / 33 行 |
| `parseJson` | 3 / 11 行 | 3 / 11 行 | 4 / 11 行 |
| `assertReadableVersion` | 無 | 無 | 2 / 4 行 |

沒有函式超過 15。`createProjectDataRowChecker` 的差異只有訊息和路徑文字，我沒有計數。

## 主張分級
| 主張 | 結論 |
|---|---|
| 寫過的值都通過 | **被推翻**（H1，實測） |
| 任何產品版本的檔都通過 | **被推翻**（H1，實測） |
| 不合就零寫入，並指出表、列、欄 | 零寫入成立（153 種錯誤組合）。形狀錯誤的列號正確；巢狀層數、狀態值等列檢查訊息仍沒有列號 |
| 欄位集合等於 41 欄，由型別保證 | 成立（讀碼） |
| 檢查的是實際存入的列 | 成立：16 種值遮蔽後形狀都沒變；「遮蔽前檢查」的錯版會紅 |
| 形狀對就讀得動 | 不成立（M2、M3、L1） |

## 反例嘗試
- **逐欄邊界值**：匯入後走約 224 個 REST 與 MCP 讀取，再加寫入、匯出、再匯入。問題只有 M2、M3、L1、L4。這裡的「沒問題」只代表沒有新的錯誤狀態，不代表畫面內容都對。
- **沒成功的攻擊**：
  - 重新排列列的順序，列號仍是檔案裡的位置。
  - 100 層巢狀收、101 層拒，兩條路徑一致。
  - 重複鍵、`__proto__`、缺欄、空字串，兩條路徑一致。
  - `previousPath: null` 不影響路徑投影。
- **檢查後才改寫的欄位**（讀碼）：`calendar_json` 重新序列化、`convention_withdrawal_json` 由系統產生、章節移除 `sourcedThrough`、`seen_json` 合併。沒有發現會變成壞形狀。
- **其他寫入路徑**（只列出，不修）：
  - 備份還原整個資料庫檔，不經過形狀檢查
  - `schema-migrations.ts` 重建報告表、回填知識回饋與慣例欄位
  - `database-initialization.ts` 補欄與回填請求
  - `database-redaction.ts` 重寫摘要
  - `knowledge-page-import.ts` 合併頁面標記
- **既有測試**：實作者的 65 個形狀測試在 Node 24.24.0 和 26.15.1 都通過，伺服器入口的 4 個在 24.24.0 通過。H1、M2、M3 在 26.15.1 也重現。
- **副本修法**：跑匯入相關 507 個測試，504 過、2 略過，只有 H1 那條錯誤期望變紅。

## 前例搜尋紀錄
查詢用語都是中性的，不含專案資訊。
- **資料庫匯入工具**：[PostgreSQL COPY 文件原始碼](https://raw.githubusercontent.com/postgres/postgres/REL_18_STABLE/doc/src/sgml/ref/copy.sgml)。預設遇錯就失敗，已插入的列不可見；要盡量載入得明確指定 `ON_ERROR`。
- **資料交換格式**：[Apache Avro 規格 Schema Resolution](https://raw.githubusercontent.com/apache/avro/main/doc/content/en/docs/%2B%2Bversion%2B%2B/Specification/_index.md)。讀取時要有寫入者的結構；讀者多出的欄位有預設值就用預設值，沒有就報錯；多餘欄位忽略。
- **資料交換格式**：[Protocol Buffers 更新訊息型別](https://raw.githubusercontent.com/protocolbuffers/protocolbuffers.github.io/main/content/programming-guides/proto3.md)。會讓新讀者讀不了舊資料的改動，歸為不安全。
- **沒找到**：「先檢查整份檔再寫任何一列」的成熟工具一手文件。COPY 是邊寫邊檢查、失敗後不可見，只有結果相同。

## 與前例的差異
- **COPY**：對使用者同樣是全有或全無。本專案在寫入前就擋，不留下廢列。
- **Avro**：它依寫入者的結構判讀。本專案用一套聯集形狀套所有版本，所以漏掉任何一個舊寫入者就會誤拒，H1 正是如此。
- **Avro 的預設值規則**支持 M3 的修法：缺欄時由讀取端補空清單。

## 參考資料對照
| 發現 | 對照 | 一致嗎 |
|---|---|---|
| H1 | Protobuf：新讀者不應讀不了舊資料 | 新版不符，修後相符 |
| M1 | Avro：先知道寫入者的結構再解讀 | 串流不符，修後相符 |
| M2、M3 | Avro：缺欄用讀者的預設值 | 不符，修後相符 |
| 零寫入 | COPY：失敗時資料不可見 | 相符 |

官網 `postgresql.org`、`avro.apache.org`、`protobuf.dev` 被本環境的網路政策擋下，改讀各專案官方原始碼庫的同一份文件。

## 未查
- 沒有舊版真實資料可驗的 5 欄：`convention_withdrawal_json`、`knowledge_page_versions.sections_json`、`seen_json`、`calendar_json`、`state_json`。只搜過寫入位置，沒有逐版證明。
- 只跑了 7 個舊版本，中間的小版本沒有逐一跑。1.6.75 和 1.7.12 的審查結果沒能產生，只有 1.7.36 有。
- 沒有開真的瀏覽器，網頁部分是元件渲染測試。
- 備份還原、合併、升級回填只列出路徑，沒有實測壞形狀。
- 副本修法沒有跑完整測試套件和型別檢查：型別檢查因副本缺建置產物，報的是找不到模組。
