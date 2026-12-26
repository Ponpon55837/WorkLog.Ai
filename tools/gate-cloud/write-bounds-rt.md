# 雲端紅隊 寫入上限

H 0 M 3 L 4

**結論：修後合併。** 寫入量法、匯出清單、拒絕時不留資料這三個核心，隨機測試都沒有打破。問題在邊緣：M1、M2 是這次造成的，M3 起點就有，但仍違反 #735「存得進去就匯得回來」。

環境：Node 26.15.1（SHASUMS256 核對通過），起點 `cc89b549`、終點 `7501bfbd`。沒有改產品檔，也沒有推送。

---

## 發現

### M1　照訊息用 `changedFilesMode: "replace"` 重送，仍然被拒
- **打破的主張**：被拒後「訊息照著做就會過」。
- **位置**：`packages/storage/src/session-record-service.ts:686`：`input.changedFiles === undefined ? "merge" : input.changedFilesMode`；文案在 `stored-value-limits.ts` 的 `remedy.session`。
- **反例**：
  1. 用 `changedFileChanges` 合併 11 次，回 413。
  2. 照訊息改用 `replace`，送同欄位、較短的 199 筆，又回 413，`changedFilesProvenance` 會變成 2,063,493。
  3. 多送 `changedFiles: []` 才回 200。
- **推翻自己**：有送 `changedFiles` 時照做會過。但 `work_finalize_session` 的提示（`apps/mcp/src/finalize-receipt.ts:76`）正好建議只送 `changedFileChanges`，所以這個用法很自然。
- **起點**：`replace` 被當成 `merge` 是原本就有的行為，但起點沒有上限，三次都回 200。拒絕與這句做法是這次新增的。
- **最小修法**：文案改成「檔案清單連同 `changedFiles` 一起送，changedFilesMode `replace`」，中英文各一處。讓 `replace` 真的取代更根本，但會改變既有語意，需另外裁決。

### M2　舊版留下的超過 32 MiB 的整列，無法帶理由作廢
- **打破的主張**：「舊資料超過上限時仍能編輯，不會被卡死」，以及使用者指南寫的出路「作廢後永久刪除」。
- **位置**：`session-record-service.ts:1770`，`setSessionVoid` 用了 `runSessionWrite`。
- **反例**：
  - 一筆超過 32 MiB 的記錄帶 16 字理由作廢，回 413（33,557,805 位元組）。訊息卻教人縮短摘要或檔案清單。
  - 未作廢時刪除回 `session_not_voided`。
  - 改成較長的標題同樣被拒。
- **推翻自己**：有出路。1 個字的理由可以作廢，先用 `replace` 縮短內容也可以。整列要超過 32 MiB，多半是多欄都很大或大量跳脫字元，情境少見，所以是 M 而不是 H。
- **起點**：作廢回 200，改標題也成功，**是這次造成的**。
- **最小修法**：刪掉作廢的這層保護，改回 `runImmediateSqlTransaction`。
  - 理由最長 1,000 字，不會讓單一欄位超限。
  - 代價是剛好貼近 32 MiB 的列，作廢後可能匯不出去；匯出會列出它，而且它已經可以刪除。
  - 錯版 8 就是這個改法，現有測試全過，表示沒有測試依賴這層保護。

### M3　隱藏副本會把同一筆記錄的事件推過上限，之後匯不出去
- **打破的主張**：寫入的接受條件；「存得進去的，匯出後同版匯得回來」。
- **位置**：`packages/storage/src/database-redaction.ts` 的 `hideSessionCopies` → `hide()`（呼叫端：`session-record-service.ts:1094`、`1436`、`1648`，`store.ts:3242`）。`refuseGrownSession` 只量 `sessions` 那一列。
- **反例**：
  1. 匯入一個 1,900,010 字元的事件，內含 95,000 個 `<private>a</private>`，匯出成功。
  2. 儲存摘要並隱藏一塊，回 `summary_updated`。
  3. 事件變成 2,280,010 字元（20 字元換成 24 字元），之後匯出回 `export_too_large`。兩條匯入路徑結果相同。
- **推翻自己**：一般寫入的事件會先遮蔽再量，走不到這裡（A2 驗證過）。只有匯入或舊資料才會保留原始標記，情境極端。
- **起點**：事件一樣長到 2,280,010，**原本就有**。差別是起點仍寫得出檔（但該值超過匯入上限），現在是整份匯出被擋。
- **最小修法**：在 `hide()` 寫回每一列的地方，用既有的 `projectDataRowExcess` 判斷，變大且超限就拒絕。只加這一處，四個呼叫端都涵蓋。

### L1　匯入允許的標題大小，也會改不了名
- 改名會把舊標題放進備註事件，所以真正的門檻低於 2,000,000：

| 舊標題 | 能匯出 | 改名 |
|---|---|---|
| 1,999,940 個 `t` | 能 | 成功 |
| 1,999,999 個 `t` | 能 | 被拒（2,000,045） |
| 2,000,000 個 `t` | 能 | 被拒（2,000,046） |
| 1,100,000 個 `"` | 能 | 被拒（2,200,046） |

- 訊息說「縮短後用同一個 idempotencyKey 重送」，但超限的是舊標題，照做沒有用。起點四種都能改名。
- 正常寫入的標題上限是 300 字，只會來自匯入或手造資料。
- **最小修法**：備註的舊標題用既有的 `boundedText` 截短，已知的「超過 2,000,000 無法改名」也一起解決。

### L2　舊版更新紀錄縮短不了，匯出訊息卻叫人縮短
- 1.7.36 的資料庫附加 128 次後，即使摘要已改短，`session_summary_updates` 仍有 7 個超限值，加上一個 151 層的事件。這些列沒有編輯入口。
- 作廢後刪除可行：實測刪除後匯出 3,476 位元組，也匯得回來。
- **最小修法**：匯出訊息對這類表只寫「刪除該筆記錄，或改用整份備份」。

### L3　列數或檔案總大小先超限時，不會同時列出超限值
- 這是讀程式得到的結論（`project-data-export-stream.ts` 的 `writeRow`），沒有另做反例。
- 排在後面的超限值要到第二次匯出才看得到，和「一次列出所有」有落差。
- **最小修法**：在文件註明，或列數、總大小超限後仍繼續量。

### L4　報告摘要的拒絕訊息用資料庫欄名
- 位置：`report-synthesis-service.ts:1307`，訊息出現 `themes_json`、`executive_summary`，而不是請求的 `themes`、`executiveSummary`。
- **最小修法**：比照 `SESSION_FIELDS` 對應欄名。

---

## 重現程式

放到 `tests/server/rt-m.test.ts`，執行：
`npx vitest run --root . --config apps/server/vitest.config.ts tests/server/rt-m.test.ts --silent=false --testTimeout 100000`

必須加 `--config`。用根目錄設定會載入兩份 storage 模組，讓 413 變成假的 500。

```ts
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { createApiHandler } from "../../apps/server/src/server.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { importThrough } from "../helpers/import-paths.js";
import { fixture } from "../helpers/repro-fixture.js";
type Any = any;
const fin = (root: string, more: object = {}): Any => ({ projectRoot: root, idempotencyKey: "k", title: "T", summary: "S.", completedAt: "2026-03-01T00:00:00.000Z", changedFiles: ["src/a.ts"], verification: { status: "passed" }, ...more });
const say = (f: () => Any) => { try { const r = f(); return r?.outcome ?? JSON.stringify(r); } catch (e) { const x = e as Any; return `${x.code}: ${x.message.slice(0, 200)} ${JSON.stringify(x.oversize?.items?.[0] ?? "")}`; } };
const exp = (s: Any) => say(() => s.writeProjectDataExport({ type: "all" }, join(mkdtempSync(join(tmpdir(), "rt-")), "x.json")));
const rest = async (store: Any) => { const server = createServer(createApiHandler(store)); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); const port = (server.address() as Any).port;
  return async (p: string, b: Any) => { const r = await fetch(`http://127.0.0.1:${port}/api/sessions/${p}?locale=zh-TW`, { method: "PATCH", headers: { "content-type": "application/json", connection: "close" }, body: JSON.stringify(b) }); const t = await r.text(); return r.ok ? `${r.status}` : `${r.status} ${t.slice(0, 260)}`; }; };

it("M1 replace without changedFiles still merges, so the message does not work", async () => {
  const f = fixture(); const { root } = f.project("p"); const id = (f.store.finalizeSession(fin(root)) as Any).session.id; const send = await rest(f.store);
  const ch = (n: number, tag: string) => Array.from({ length: n }, (_, j) => ({ path: `${tag}/${j}-${"x".repeat(900)}`, status: "modified" }));
  let i = 0, r = "200"; while (r === "200" && i < 20) r = await send(`${id}/metadata`, { changedFilesMode: "merge", changedFileChanges: ch(200, "r" + i++) });
  console.log("M1 merges", i, r);
  console.log("M1 follow it: replace, 199 items:", await send(`${id}/metadata`, { changedFilesMode: "replace", changedFileChanges: ch(199, "z") }));
  console.log("M1 with changedFiles []:", await send(`${id}/metadata`, { changedFilesMode: "replace", changedFiles: [], changedFileChanges: ch(199, "z") }));
});
it("M2 a row an older version stored over 32 MiB cannot be voided with a reason", async () => {
  const f = fixture(); const { root } = f.project("p"); const id = (f.store.finalizeSession(fin(root)) as Any).session.id; const u = "\u0001".repeat(1_398_200);
  f.db.prepare("UPDATE sessions SET summary=?, agent_model=?, commit_sha=?, git_branch=?").run(u, u, u, u); const send = await rest(f.store);
  console.log("M2 delete before void:", say(() => f.store.deleteSession(id)));
  console.log("M2 longer title:", say(() => f.store.updateSessionTitle({ sessionId: id, idempotencyKey: "t", title: "A longer title" } as Any)));
  console.log("M2 void:", await send(`${id}/void`, { voided: true, reason: "這筆超過上限，先作廢再永久刪除。" }));
});
it("M3 hiding one block in the summary grows an imported event past the limit", () => {
  const B = "<private>a</private>"; const src = fixture(); const { root } = src.project("p"); src.store.finalizeSession(fin(root, { events: [{ type: "note", summary: "E", details: { log: "x" } }] }));
  const bundle = src.store.exportProjectData({ type: "all" }) as Any; bundle.tables.work_events[0].details_json = JSON.stringify({ log: B.repeat(95_000) });
  for (const path of ["bundle", "stream"] as const) { const s = new WorkIntelligenceStore(":memory:"); const db = (s as Any).db; importThrough(path, s, bundle);
    s.updateProject(db.prepare("SELECT id FROM projects").get().id, { status: "tracked" }); const id = db.prepare("SELECT id FROM sessions").get().id; const len = () => db.prepare("SELECT length(details_json) n FROM work_events").get().n;
    console.log("M3", path, "imported", len(), "export", exp(s));
    console.log("M3 save", say(() => s.updateSessionSummary({ sessionId: id, idempotencyKey: "u", mode: "replace", summary: B + " x", privateSelection: { baseVersion: (s.getSessionById(id) as Any).writeRevision, blocks: [{ field: "summary", start: 0, end: B.length }] } } as Any)), len(), "export", exp(s)); s.close(); }
});
it("L1 a title at the import limit cannot be renamed", () => {
  for (const [c, n] of [["t", 1_999_940], ["t", 1_999_999], ["t", 2_000_000], ['"', 1_100_000]] as const) { const f = fixture(); const { root } = f.project("p"); const id = (f.store.finalizeSession(fin(root)) as Any).session.id;
    f.db.prepare("UPDATE sessions SET title=?").run(c.repeat(n)); const e = exp(f.store).slice(0, 30);
    console.log("L1", c, n, "export", e, "rename", say(() => f.store.updateSessionTitle({ sessionId: id, idempotencyKey: "t", title: "Short" } as Any)), "| void", say(() => f.store.setSessionVoid({ sessionId: id, voided: true, reason: "x" } as Any)), "| delete", say(() => f.store.deleteSession(id)).slice(0, 40)); }
});
```

輸出重點（終點 → 起點）：

| | 終點 | 起點 |
|---|---|---|
| M1 照訊息做 | 413 | 200（沒有上限） |
| M2 作廢 | 413 | 200 |
| M3 儲存後 | 2,280,010，匯出被拒 | 2,280,010，匯出成功 |
| L1 後三種改名 | 被拒 | 成功 |

L1 最後的刪除會印 `session_backup_failed`，這是測試用記憶體資料庫、沒有備份目錄所致，不是產品問題。

---

## 逐項結果

1. **隨機測試**：自寫真值，全部通過。
   - 量法 400 列。超過 32 MiB 的 17 列都量到；另有 18 列未超過也被判超限，都在離上限不到 936 位元組的保守範圍內。
   - 邊界寫入 160 組：接受 81、拒絕 79。拒絕後 8 張表內容完全相同；匯得出去的，兩條路徑匯回後 `sessions` 與 `work_events` 相同。
   - 清單 100 組共 485 個超限值，其中 2 組超過 20 個。總數、位置與兩條匯入路徑一致。
   - 「空資料庫」只看既有測試與程式，沒有做滿 100 組；「跨入口一致」只測了 REST 與 storage。這兩條未達任務書要求的組數。
2. **寫入後才變大的路徑**：隱藏副本沒擋（M3）。合併、附加、取代、完成開工記錄、升級、匯入後編輯都有擋。作廢擋過頭（M2），還原沒有單獨測。更新紀錄見 L2。
3. **標題不是唯一卡住的情況**：另有 M2 與 L2。標題的簡單出路見 L1。
4. **照訊息做**：摘要改 `replace`、檔案清單帶 `changedFiles` 用 `replace`、事件縮短後用同一個 key 重送，都會過。失敗的是 M1、M2、L1。報告的兩種訊息沒有實際走過。
5. **1.7.36**：超限資料庫升級後，匯出列出的 11 處全部正確。一般大小的匯出檔經兩條路徑匯入、附加、再匯出、再匯入，除 `projects` 未比對外各表相同。
6. **成本**：每次寫入多兩次 `octet_length` 查詢，接近上限才讀整列。各跑兩次的中位數（毫秒）：

| 操作 | 起點 | 終點 |
|---|---|---|
| 完成小記錄 | 3.4–3.5 | 3.4–3.6 |
| 附加小摘要 | 1.3–1.5 | 1.5–1.8 |
| 完成 1 MB 記錄 | 23–26 | 29 |
| 附加到約 1.8M 摘要 | 75–79 | 99–103 |
| 該記錄改標題 | 17 | 40–42 |
| 匯出 | 333–369 | 376–411 |

   大記錄改標題約 2.4 倍，但絕對值仍小，可接受。

7. **各提交**：`b3baf5a8`（46 個測試）與 `4627933c`（98 個測試）單獨跑自己的相關測試都通過，沒看到靠後面提交才正確的狀態。改過期望值的測試我逐條看過，都是裁定的直接結果：
   - widest-row：200 個改名都帶 1,000 字舊路徑，現在被拒。
   - issue-659 V3/V5：由「能匯入」改為「寫入被拒」；V4 改測 200,000 與 200,001 的邊界。
   - server、backup-worker、rest-strict：加了專案，因為空資料庫不再匯出。
   - schema 與 parity：只改訊息文字。
8. **錯版 12 種：抓到 3 種，漏掉 9 種**（基線全過；跑 10 個寫入上限相關的測試檔，不是完整套件）。

| 錯版 | 結果 | 缺的測試 |
|---|---|---|
| 1 等大小也拒 | 抓到 | |
| 6 清單列序差一 | 抓到 | |
| 7 總數停在 20 | 抓到 | |
| 2 完成記錄的門檻放寬成 2 倍 | 漏，**已證實會存進 2,089,211** | 單次完成記錄、值在 2M–4M 之間 → 拒絕 |
| 4 完成記錄時忘了原大小 | 漏，**已證實會誤拒** | 超限開工記錄以較小的超限值完成 → 接受 |
| 5 整列門檻少乘 6 | 漏，**已證實會存進超過 32 MiB 的列** | 大量控制字元、JSON 後超過 32 MiB → 拒絕 |
| 3 完成記錄的門檻忽略隱藏 | 漏 | 可能等價：內容進來前已遮蔽，沒找到反例 |
| 8 作廢未保護 | 漏 | 依 M2 建議直接刪除，並加「超限列可作廢」 |
| 9 工作摘要未保護 | 漏 | 貼近 32 MiB 的列加長工作摘要 → 拒絕 |
| 10 網頁編輯未保護 | 漏 | 同上，走網頁儲存 |
| 11 報告摘要未保護 | 漏 | 超限報告摘要發布 → 拒絕 |
| 12 驗證寫入未保護 | 漏 | 貼近 32 MiB 的列加長驗證 → 拒絕 |

## 四問
任務書沒有列出四問的題目，以下依它寫的原則回答：
1. **從根因處理了嗎？** 大致是，匯出與寫入共用同一個量法。例外是 M3：量的範圍是「`sessions` 列」，不是「這次寫入改到的每一列」。
2. **同類都找了嗎？** 沒有，漏了 `hide()` 改寫的其他表。
3. **能用公式嗎？** 能，「變大且超限才拒」已足夠，M3 套用同一條即可。
4. **有疊床架屋嗎？** 作廢的保護是多的，建議刪除。

## 同類
- 改寫其他表卻不量：`git grep -n "hideSessionCopies(" -- packages apps`。`db:redact` 的私密整理走同一個 `hide()`，也有同樣風險，未實跑。
- 所有上限入口：`git grep -n "runSessionWrite\|refuseGrownSession\|refuseOversizedRow" -- packages apps`
- `replace` 被當成 `merge`：`git grep -n "changedFilesMode" -- packages apps docs`
- 插入可變長內容的表：`git grep -nE "INSERT INTO (work_events|raw_snapshots|session_verification_updates|session_diagrams|report_presentations)" -- packages/storage/src`。圖表、展示、Knowledge 等正常輸入都有遠低於 2M 的上限，沒找到反例。

## 主張分級

| 主張 | 結果 |
|---|---|
| 寫入的接受條件 | `sessions` 列與事件插入成立；隱藏副本打破（M3） |
| 拒絕時所有表不變 | 79 次拒絕都成立（比對 8 張表） |
| 匯出成功則兩條路徑都收；超限不寫檔、不覆蓋 | 成立 |
| 清單筆數與位置 | 超限值成立；列數或總大小先超限時不完整（L3） |
| 遮蔽後才量 | 匯出與事件插入成立；隱藏副本未量 |
| 空資料庫 | 沒找到反例，組數不足 |
| 各入口一致 | REST 與 storage 一致；其餘未完整驗證 |
| 驗收：訊息照做會過 | 不成立（M1、M2、L1） |
| 驗收：舊資料不卡死 | 部分不成立（M2、L1），都有出路 |

## 反例嘗試
沒有打破的嘗試：
- 中文、表情符號、孤立代理、引號、反斜線、控制字元、U+2028，在上限 −7 到 +1 之間。
- 巢狀 98–102 與 3,000 層，鍵與字串內含括號。
- 用 `cookie:a=` 讓遮蔽改變長度。
- 完成開工記錄時同時隱藏與送大事件：事件先遮蔽，插入時就被拒。
- 作廢 REST 曾出現 500：是我用錯測試設定，不是產品錯誤。

**`tests/storage/rt-f.test.ts`**（錯版 2、4、5 的反例；用 `--config packages/storage/vitest.config.ts`）
```ts
import { expect, it } from "vitest";
import { fixture } from "../helpers/repro-fixture.js";
import { finalizeSessionInputSchema } from "../../packages/schema/src/index.js";
type Any = any;
const body = (root: string, n: number, more: object = {}) => finalizeSessionInputSchema.parse({ projectRoot: root, idempotencyKey: "k", title: "T", summary: "S.",
  completedAt: "2026-03-01T00:00:00.000Z", verification: { status: "passed" }, changedFiles: Array.from({ length: n }, (_, j) => `src/f${j}.ts`),
  changedFilesProvenance: Array.from({ length: n }, (_, j) => ({ path: `src/f${j}.ts`, sources: ["agent"], references: Array.from({ length: 20 }, (_, q) => `${q} ${"y".repeat(900)}`) })), ...more }) as Any;
const code = (g: () => Any) => { try { return g().outcome; } catch (e) { return (e as Any).code; } };
const size = (f: Any) => f.db.prepare("SELECT length(changed_files_provenance_json) n FROM sessions").get()?.n;
it("one new finalize between 2M and 4M is refused", () => {
  const f = fixture(); const { root } = f.project("p"); const r = code(() => f.store.finalizeSession(body(root, 115)));
  console.log("F1", r, size(f)); expect(r).toBe("stored_value_too_large");
});
it("completing an over-limit start record with a smaller over-limit value is accepted", () => {
  const f = fixture(); const { root } = f.project("p"); f.store.finalizeSession(body(root, 1, { verification: { status: "in_progress" } }));
  f.db.prepare("UPDATE sessions SET changed_files_provenance_json=?").run(JSON.stringify(body(root, 125).changedFilesProvenance));
  const was = size(f); const r = code(() => f.store.finalizeSession(body(root, 115))); console.log("F2", was, r, size(f)); expect(r).toBe("finalized");
});
it("a row of control characters passes 32 MiB of JSON while its stored bytes are under 6 MB", () => {
  const f = fixture(); const { root } = f.project("p"); const id = (f.store.finalizeSession(body(root, 1)) as Any).session.id;
  const each = Math.floor((32 * 1024 * 1024 - 6_000) / 6 / 4); const u = "\u0001";
  f.db.prepare("UPDATE sessions SET void_reason=?, agent_model=?, commit_sha=?, git_branch=?, changed_files_provenance_json='[]'").run(u.repeat(each), u.repeat(each), u.repeat(each), u.repeat(each));
  const r = code(() => f.store.updateSessionSummary({ sessionId: id, idempotencyKey: "a", mode: "append", summary: "q".repeat(9_000) } as Any));
  console.log("F3", each, r); expect(r).toBe("stored_value_too_large");
});
```

**`tests/storage/rt-c.test.ts`**（隨機；`S=0..3 N=4` 分四片，執行方式同上）
```ts
import { Buffer } from "node:buffer";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { fixture } from "../helpers/repro-fixture.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { projectDataRowExcess, PROJECT_DATA_EXPORT_COLUMNS } from "../../packages/core/src/index.js";
type Any = any;
const LIM = 2_000_000, ROW = 32 * 1024 * 1024, S = Number(process.env.S ?? 0), N = Number(process.env.N ?? 1);
const rng = (seed: number) => { let a = (seed + 1) * 0x9e3779b1 | 0; const f = () => { a = a + 0x6d2b79f5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
  const int = (l: number, h: number) => l + Math.floor(f() * (h - l + 1)); return { f, int, pick: <T>(x: readonly T[]): T => x[int(0, x.length - 1)]! }; };
const UN = ["a", "漢", "é", "😀", '"', "\\", "\n", "\u0001", "\u007f", "\u2028", "a\t漢😀\"", "\ud800x"];
const fill = (u: string, n: number) => { let s = u.repeat(Math.ceil(n / u.length)).slice(0, n); return s; };
const deep = (n: number): Any => { let v: Any = "z[[{"; for (let i = 0; i < n; i++) v = i % 3 ? [v] : { "k]": v }; return v; };
const depthOf = (v: Any): number => { let d = 0; let lv: Any[] = [v]; for (;;) { lv = lv.filter((x) => x && typeof x === "object").flatMap((x) => { return [Object.values(x)]; }) as Any; if (!lv.length) return d; d++; lv = (lv as Any[]).flat(1); } };
const truth = (row: Any) => { const o: string[] = []; for (const [c, v] of Object.entries(row) as Any) if (typeof v === "string") { if (v.length > LIM) o.push(`${c}:length:${v.length}`); if (c.endsWith("_json")) { const d = depthOf(JSON.parse(v)); if (d > 100) o.push(`${c}:depth:${d}`); } } return o; };

it("core measure vs own truth", () => {
  const seen: Any = { rows: 0, over: 0, bytes: 0, band: 0 };
  for (let i = 0; i < 400; i++) { if (i % N !== S) continue; const r = rng(i); const row: Any = {};
    const big = i % 8 === 0;
    for (const c of PROJECT_DATA_EXPORT_COLUMNS.sessions) {
      if (c === "redaction_count") row[c] = r.int(0, 1e9);
      else if (c === "changed_files_confirmed" || c === "voided_at") row[c] = null;
      else if (c.endsWith("_json")) row[c] = JSON.stringify(r.f() < 0.3 ? deep(r.pick([98, 99, 100, 101, 102, 3000])) : [fill(r.pick(UN), r.int(0, 50))]);
      else if (["title", "summary", "void_reason"].includes(c)) row[c] = r.f() < (big ? 1 : 0.4) ? fill(big ? "\u0001" : r.pick(UN), LIM + r.pick([-1, 0, 1, -7])) : "x";
      else row[c] = "id";
    }
    if (big) { const left = ROW - Buffer.byteLength(JSON.stringify({ ...row, void_reason: "" })) + r.pick([-3000, -1200, -1, 0, 1, 7, 5000]); row.void_reason = fill("a", Math.max(0, Math.min(left, LIM))); if (left > LIM) row.agent_model = fill("\u0001", Math.floor((left - LIM) / 6)); }
    const got = projectDataRowExcess("sessions", row); const bytes = Buffer.byteLength(JSON.stringify(row));
    expect(got.filter((x) => x.limit !== "bytes").map((x) => `${x.column}:${x.limit}:${x.size}`).sort()).toEqual(truth(row).sort());
    const b = got.find((x) => x.limit === "bytes"); seen.rows++; seen.over += got.length ? 1 : 0;
    if (bytes > ROW) { expect(b).toBeTruthy(); seen.bytes++; } else if (b) { seen.band++; expect(ROW - bytes).toBeLessThan(26 * 36); }
  }
  console.log("CORE", JSON.stringify(seen));
}, 600_000);

const fin = (root: string, key: string, more: object = {}): Any => ({ projectRoot: root, idempotencyKey: key, title: "T " + key, summary: "S.", completedAt: "2026-03-01T00:00:00.000Z", changedFiles: ["src/a.ts"], verification: { status: "passed" }, ...more });
const snap = (db: Any) => ["sessions", "work_events", "session_summary_updates", "projects", "outstanding_items", "session_decisions", "raw_snapshots", "session_verification_updates"].map((t) => JSON.stringify(db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all())).join("|");

it("write at the boundary, then export and both imports", () => {
  const seen: Any = { n: 0, ok: 0, refused: 0, listed: 0 };
  for (let i = 0; i < 160; i++) { if (i % N !== S) continue; const r = rng(5000 + i); seen.n++;
    const f = fixture(); const { root } = f.project("p"); const db = f.db as Any;
    const id = (f.store.finalizeSession(fin(root, "k")) as Any).session.id;
    const kind = r.pick(["append", "append", "details", "depth", "legacyAppend", "legacyReplace"]); const d = r.pick([-1, 0, 1, 2]);
    let want = true; let call: () => Any; const u = r.pick(UN.filter((x) => x !== "\n" && x !== "\ud800x" ));
    if (kind === "details") { const shell = JSON.stringify({ t: "" }).length; let t = ""; const per = JSON.stringify(u).length - 2; const total = LIM + d - shell; t = u.repeat(Math.floor(total / per)); t += "b".repeat(total - Math.floor(total / per) * per);
      want = d <= 0; call = () => f.store.finalizeSession(fin(root, "e", { events: [{ type: "note", summary: "E", details: { t } }] })); }
    else if (kind === "depth") { const n = r.pick([98, 99, 100]); want = n + 1 <= 100; call = () => f.store.finalizeSession(fin(root, "e", { events: [{ type: "note", summary: "E", details: { a: deep(n) } }] })); }
    else { const add = "q".repeat(r.int(1, 19_000)); const legacy = kind.startsWith("legacy"); const have = legacy ? LIM + r.int(1, 9999) : LIM + d - 2 - add.length;
      const body = fill(u, have - 1).replace(/^[\s\u2028]/, "s"); const cur = (body.length < have ? body + "e".repeat(have - body.length) : body); db.prepare("UPDATE sessions SET summary=?").run(cur);
      const mode = kind === "legacyReplace" ? "replace" : "append"; want = kind === "legacyReplace" ? true : legacy ? false : d <= 0;
      if (/[\ud800-\udbff](?![\udc00-\udfff])/.test(cur)) want = want; 
      call = () => f.store.updateSessionSummary({ sessionId: id, idempotencyKey: "s", mode, summary: add } as Any); }
    const before = snap(db); let err: Any; try { const o = call!(); expect(["finalized", "summary_updated"]).toContain(o.outcome); } catch (e) { err = e; }
    const label = `${i} ${kind} ${JSON.stringify(u)} ${d}`;
    if (err && err.code !== "stored_value_too_large") throw new Error(label + String(err));
    expect(!err, label).toBe(want); if (err) { seen.refused++; expect(snap(db), label).toBe(before); } else seen.ok++;
    const dir = mkdtempSync(join(tmpdir(), "rtc-")); const t = join(dir, "x.json");
    const masked = f.store.exportProjectData({ type: "all" }) as Any; const over = Object.entries(masked.tables).flatMap(([tb, rows]: Any) => rows.flatMap((row: Any, ix: number) => truth(row).map((x) => `${tb}[${ix}].${x}`)));
    writeFileSync(t + "2", "keep");
    let ex: Any; try { f.store.writeProjectDataExport({ type: "all" }, t); } catch (e) { ex = e; }
    expect(!!ex, label).toBe(over.length > 0);
    if (ex) { seen.listed++; expect(ex.oversize.items.map((x: Any) => `${x.table}[${x.index}].${x.column}:${x.limit}:${x.size}`).sort()).toEqual(over.sort()); expect(existsSync(t)).toBe(false); }
    else for (const path of IMPORT_PATHS) { const st = new WorkIntelligenceStore(":memory:"); importThrough(path, st, JSON.parse(readFileSync(t, "utf8"))); const back = st.exportProjectData({ type: "all" }) as Any; expect(back.tables.sessions).toEqual(masked.tables.sessions); expect(back.tables.work_events).toEqual(masked.tables.work_events); st.close(); }
    rmSync(dir, { recursive: true, force: true }); f.store.close = f.store.close;
  }
  console.log("WRITE", JSON.stringify(seen));
}, 600_000);

it("listing of legacy values: every one, in the place the import says", () => {
  const seen: Any = { n: 0, items: 0, over20: 0, first: 0 };
  for (let i = 0; i < 100; i++) { if (i % N !== S) continue; const r = rng(9000 + i); seen.n++;
    const f = fixture(); const { root } = f.project("p"); const db = f.db as Any; const rows = r.int(2, 7);
    for (let k = 0; k < rows; k++) f.store.finalizeSession(fin(root, "k" + k, { events: [{ type: "note", summary: "E", details: { a: k } }, { type: "note", summary: "F" }], workSummary: { outcomes: ["o"], scope: ["s"], decisions: ["d" + k], verification: [], nextSteps: ["n" + k] } }));
    const many = i % 10 === 0;
    for (const row of db.prepare("SELECT id FROM work_events ORDER BY id").all()) { if (r.f() < (many ? 1 : 0.2)) db.prepare("UPDATE work_events SET details_json=? WHERE id=?").run(JSON.stringify(deep(r.pick([100, 101, 150]))), row.id); if (r.f() < (many ? 0.7 : 0.1)) db.prepare("UPDATE work_events SET summary=? WHERE id=?").run(r.pick([fill("漢", LIM + r.int(0, 2)), "cookie:a=\n".repeat(r.pick([60_000, 150_000]))]), row.id); }
    for (const row of db.prepare("SELECT id FROM sessions").all()) if (r.f() < 0.25) db.prepare("UPDATE sessions SET summary=? WHERE id=?").run(fill("y", LIM + r.int(0, 3)), row.id);
    const masked = f.store.exportProjectData({ type: "all" }) as Any;
    const over = Object.entries(masked.tables).flatMap(([tb, rs]: Any) => rs.flatMap((row: Any, ix: number) => truth(row).map((x) => `${tb}[${ix}].${x}`)));
    const dir = mkdtempSync(join(tmpdir(), "rtc-")); const t = join(dir, "x.json"); let ex: Any; try { f.store.writeProjectDataExport({ type: "all" }, t); } catch (e) { ex = e; }
    expect(!!ex).toBe(over.length > 0);
    if (ex) { expect(ex.oversize.total).toBe(over.length); const items = ex.oversize.items.map((x: Any) => `${x.table}[${x.index}].${x.column}:${x.limit}:${x.size}`); expect(items.length).toBe(Math.min(20, over.length)); for (const x of items) expect(over).toContain(x); seen.items += over.length; if (over.length > 20) seen.over20++;
      for (const path of IMPORT_PATHS) { const st = new WorkIntelligenceStore(":memory:"); let m = ""; try { importThrough(path, st, masked); } catch (e) { m = (e as Error).message; } const at = /tables\.([a-z_]+\[\d+\]\.[a-z_]+)/.exec(m)?.[1]; expect(over.map((x) => x.split(":")[0]), m).toContain(at); seen.first++; st.close(); } }
    rmSync(dir, { recursive: true, force: true });
  }
  console.log("LIST", JSON.stringify(seen));
}, 600_000);
```

**1.7.36 產生器**（在 `0c4533f3` 的 `tests/storage/rt-old-gen.test.ts` 執行；把 `["over"]` 改成 `["small"]` 再跑一次，得到另一份）
```ts
import { mkdirSync, rmSync } from "node:fs";
import { expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { finalizeSessionInputSchema, updateSessionMetadataInputSchema } from "../../packages/schema/src/index.js";
type Any = any;
it("gen", () => {
  const D = "/tmp/rt-old";  mkdirSync(D + "/proj", { recursive: true });
  for (const kind of ["over"]) {
    rmSync(`${D}/${kind}.sqlite`, { force: true }); rmSync(`${D}/${kind}.json`, { force: true }); const store = new WorkIntelligenceStore(`${D}/${kind}.sqlite`); const root = D + "/proj";
    const p = store.addProject("Old", root); store.updateProject(p.id, { status: "tracked" });
    const fin = (key: string, more: object = {}) => (store.finalizeSession(finalizeSessionInputSchema.parse({ projectRoot: root, idempotencyKey: key, title: "Old " + key, summary: "S.", completedAt: "2026-03-01T00:00:00.000Z", changedFiles: ["src/a.ts"], verification: { status: "passed" }, workSummary: { outcomes: ["o"], scope: ["s"], decisions: ["d"], verification: ["v"], nextSteps: ["n"] }, ...more }) as Any) as Any).session.id;
    const s1 = fin("append"); const n = kind === "over" ? 128 : 5;
    for (let i = 0; i < n; i++) store.updateSessionSummary({ sessionId: s1, idempotencyKey: "a" + i, mode: "append", summary: `${i} ` + "漢字 text ".repeat(2000) } as Any);
    const s2 = fin("files"); for (let i = 0; i < (kind === "over" ? 14 : 2); i++) store.updateSessionMetadata(updateSessionMetadataInputSchema.parse({ sessionId: s2, changedFilesMode: "merge", changedFiles: Array.from({ length: 200 }, (_, j) => `r${i}/${j}-${"x".repeat(900)}`) }) as Any);
    let v: Any = 1; for (let i = 0; i < (kind === "over" ? 150 : 20); i++) v = [v];
    fin("deep", { events: [{ type: "note", summary: "E", details: { v } }] });
    console.log(kind, (store as Any).db.prepare("SELECT max(length(summary)) a, max(length(changed_files_json)) b FROM sessions").get(), (store as Any).db.prepare("SELECT count(*) c, max(length(resulting_summary)) r, sum(length(resulting_summary)>2000000) o FROM session_summary_updates").get());
    store.writeProjectDataExport ? (() => { try { console.log(store.writeProjectDataExport({ type: "all" }, `${D}/${kind}.json`)); } catch (e) { console.log("export", String(e)); } })() : console.log("no stream export");
    store.close();
  }
  expect(1).toBe(1);
}, 300_000);
```

**`tests/storage/rt-d.test.ts`**（升級、匯入、成本；用 `npx vitest run --root .` 執行，在這個設定下，第三個測試的作廢 REST 那行在終點會誤報 500，以上面的 M2 為準）
```ts
import { copyFileSync, mkdtempSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { expect, it } from "vitest";
import { fixture } from "../helpers/repro-fixture.js";
import { importThrough } from "../helpers/import-paths.js";
import { fillRow } from "../helpers/write-bounds.js";
import { WorkIntelligenceStore, readProjectDataImportFile } from "../../packages/storage/src/index.js";
import { updateSessionMetadataInputSchema, finalizeSessionInputSchema } from "../../packages/schema/src/index.js";
import { createApiHandler } from "../../apps/server/src/server.js";
type Any = any;
const say = (f: () => Any) => { try { const r = f(); return r?.outcome ?? JSON.stringify(r)?.slice(0, 200); } catch (e) { const x = e as Any; return `${x.code ?? x.name}: ${x.message.slice(0, 260)} ${x.oversize ? `total ${x.oversize.total} ` + x.oversize.items.map((i: Any) => `${i.table}[${i.index}].${i.column}:${i.limit}:${i.size}`).join(" ") : ""}`; } };
const dir = () => mkdtempSync(join(tmpdir(), "rtd-"));
const base = (root: string, key: string, more: object = {}) => finalizeSessionInputSchema.parse({ projectRoot: root, idempotencyKey: key, title: "T", summary: "S.", completedAt: "2026-03-01T00:00:00.000Z", changedFiles: ["src/a.ts"], verification: { status: "passed" }, ...more }) as Any;
it("1.7.36 over-limit database: upgrade, export, edit, export, delete", () => {
  const d = dir(); const db = join(d, "o.sqlite"); copyFileSync("/tmp/rt-old/over.sqlite", db);
  const store = new WorkIntelligenceStore(db, { backup: { directory: join(d, "b") } } as Any); const q = (store as Any).db;
  const ex = (n: string) => say(() => store.writeProjectDataExport({ type: "all" }, join(d, n)));
  console.log("U export", ex("1.json"));
  console.log("U export with limit 256MiB", say(() => store.writeProjectDataExport({ type: "all" }, join(d, "1b.json"), 256 * 1024 * 1024)));
  const id = (k: string) => q.prepare("SELECT id FROM sessions WHERE idempotency_key=?").get(k).id;
  console.log("U title", say(() => store.updateSessionTitle({ sessionId: id("append"), idempotencyKey: "t", title: "new" } as Any)));
  console.log("U append", say(() => store.updateSessionSummary({ sessionId: id("append"), idempotencyKey: "z", mode: "append", summary: "more" } as Any)));
  console.log("U replace", say(() => store.updateSessionSummary({ sessionId: id("append"), idempotencyKey: "z", mode: "replace", summary: "short" } as Any)));
  console.log("U files merge", say(() => store.updateSessionMetadata(updateSessionMetadataInputSchema.parse({ sessionId: id("files"), changedFilesMode: "merge", changedFiles: ["src/zz.ts"] }) as Any)));
  console.log("U files replace", say(() => store.updateSessionMetadata(updateSessionMetadataInputSchema.parse({ sessionId: id("files"), changedFiles: ["src/zz.ts"] }) as Any)));
  console.log("U export after every edit", ex("2.json"));
  for (const k of ["append", "deep"]) { console.log("U void", say(() => store.setSessionVoid({ sessionId: id(k), voided: true, reason: "too large" } as Any)), "delete", say(() => store.deleteSession(id(k)))); }
  console.log("U export", ex("3.json"), existsSync(join(d, "3.json")));
  const i = new WorkIntelligenceStore(":memory:"); importThrough("bundle", i, JSON.parse(readFileSync(join(d, "3.json"), "utf8"))); console.log("U imported", (i as Any).db.prepare("SELECT count(*) n FROM sessions").get()); store.close();
});
it("1.7.36 file: import, edit, export, import", () => {
  for (const path of ["bundle", "stream"] as const) { const s = new WorkIntelligenceStore(":memory:"); const q = (s as Any).db;
    importThrough(path, s, JSON.parse(readFileSync("/tmp/rt-old/small.json", "utf8"))); s.updateProject(q.prepare("SELECT id FROM projects").get().id, { status: "tracked" });
    const id = q.prepare("SELECT id FROM sessions WHERE idempotency_key='append'").get().id; const r = say(() => s.updateSessionSummary({ sessionId: id, idempotencyKey: "z", mode: "append", summary: "more" } as Any));
    const t = join(dir(), "x.json"); const e = say(() => s.writeProjectDataExport({ type: "all" }, t)); const back = new WorkIntelligenceStore(":memory:"); importThrough(path, back, JSON.parse(readFileSync(t, "utf8")));
    const A = s.exportProjectData({ type: "all" }) as Any, C = back.exportProjectData({ type: "all" }) as Any; console.log("F", path, r, e); for (const k of Object.keys(A.tables)) if (k !== "projects") expect(C.tables[k]).toEqual(A.tables[k]); }
});
it("row over 32 MiB: void", async () => {
  const f = fixture({ onDisk: true }); const { root } = f.project("d"); const id = (f.store.finalizeSession(base(root, "k")) as Any).session.id; fillRow(f, id, -5_000);
  const server = createServer(createApiHandler(f.store)); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); const port = (server.address() as Any).port;
  const send = async (m: string, p: string, b: Any) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); return `${r.status} ${(await r.text()).slice(0, 420)}`; };
  console.log("D delete unvoided", say(() => f.store.deleteSession(id)));
  console.log("D void", say(() => f.store.setSessionVoid({ sessionId: id, voided: true, reason: "這筆超過上限，先作廢再永久刪除。" } as Any)));
  console.log("D void REST", await send("PATCH", `/api/sessions/${id}/void?locale=zh-TW`, { voided: true, reason: "這筆超過上限，先作廢再永久刪除。" }));
  console.log("D void 1 char", say(() => f.store.setSessionVoid({ sessionId: id, voided: true, reason: "x" } as Any)));
  await new Promise((r) => server.close(r)); void readProjectDataImportFile; void mkdirSync;
});
it("cost", () => {
  const f = fixture({ onDisk: true }); const { root } = f.project("t"); const time = (n: number, g: (i: number) => void) => { const a: number[] = []; for (let i = 0; i < n; i++) { const t = performance.now(); g(i); a.push(performance.now() - t); } a.sort((x, y) => x - y); return a[n >> 1]!.toFixed(2); };
  let id = ""; const out: Any = {};
  out.finalizeSmall = time(200, (i) => { id = (f.store.finalizeSession(base(root, "s" + i)) as Any).session.id; });
  out.appendSmall = time(200, (i) => { f.store.updateSessionSummary({ sessionId: id, idempotencyKey: "a" + i, mode: i % 10 ? "append" : "replace", summary: "x".repeat(100) } as Any); });
  out.finalize1MB = time(20, (i) => { f.store.finalizeSession(base(root, "b" + i, { events: [{ type: "note", summary: "E", details: { t: "漢a".repeat(500_000) } }] })); });
  f.db.prepare("UPDATE sessions SET summary=? WHERE id=?").run("漢a ".repeat(600_000), id);
  out.append1_8M = time(15, (i) => { f.store.updateSessionSummary({ sessionId: id, idempotencyKey: "c" + i, mode: "append", summary: "x".repeat(100) } as Any); });
  out.title1_8M = time(15, (i) => { f.store.updateSessionTitle({ sessionId: id, idempotencyKey: "tt" + i, title: "t" + i } as Any); });
  out.export = time(5, (i) => { f.store.writeProjectDataExport({ type: "all" }, join(dir(), "x" + i)); });
  console.log("COST", JSON.stringify(out));
});
```

**錯版替換**（只換錨點後第一個符合處；S = `packages/storage/src/`）
```text
1  S stored-value-limits.ts          excess.size > sizeIn → excess.size >= sizeIn
2  S stored-value-limits.ts          return units > MAX_PROJECT_DATA_VALUE_LENGTH; → return units > 2 * MAX_PROJECT_DATA_VALUE_LENGTH;
3  S store.ts                        if (hidden.length > 0 || mayExceed) refuse → if (mayExceed) refuse
4  S store.ts                        刪除 if (mayExceed) excessBefore = sessionExcess(this.db, sessionId);
5  S stored-value-limits.ts          }) * 6 + → }) * 1 +
6  S project-data-export-stream.ts   findings.add(source.table, index, written) → index + 1
7  S project-data-export-stream.ts   this.total += 1; 移到 if (this.items.length === MAX_NAMED_OVERSIZE) continue; 之後
8  S session-record-service.ts       setSessionVoid 的 runSessionWrite(this.db, input.sessionId, () → runImmediateSqlTransaction(this.db, ()
9  同檔                              UpdateSessionWorkSummaryResult 那處，同樣替換
10 同檔                              SaveSessionEditsResult 那處，同樣替換
11 S report-synthesis-service.ts     const version = { 之後的 refuseOversizedRow( "report_summaries" → 不做事的函式
12 S session-record-service.ts       runSessionWrite(this.db, sessionId, () → runImmediateSqlTransaction(this.db, ()
```

另有三個較早的測試檔 `rt-a`、`rt-b`、`rt-e`，內容已由 `rt-m` 取代，沒有貼。唯一未併入的是 A2（完成開工記錄），全文如下；`base`、`tryIt`、`target`、`longest` 分別是建立輸入、印出結果或錯誤、暫存匯出路徑、取欄位最大長度的小函式：
```ts
it("A2 hide copies: finalize completes a start record", () => {
  const f = fixture(); const { root } = f.project("a2"); const B = "<private>a</private>";
  const st = (f.store.finalizeSession(base(root, "k", { verification: { status: "in_progress" } })) as Any).session;
  const v = (f.store.getSessionById(st.id) as Any).writeRevision;
  const r = tryIt(() => f.store.finalizeSession(base(root, "k", { summary: B + " x", privateSelection: { baseVersion: v, blocks: [{ field: "summary", start: 0, end: B.length }] },
    events: [{ type: "note", summary: "E", details: { log: B.repeat(95_000) } }] })));
  console.log("A2", r, longest(f, "work_events", "details_json"), "export", tryIt(() => f.store.writeProjectDataExport({ type: "all" }, target())));
});
```

## 與前例的差異
不適用。任務書說明前例在設計時已查過，本輪只驗證實作。

## 前例搜尋紀錄
沒有搜尋，依任務書「不做前例研究」。

## 未查
- MCP、命令列、背景程序的 M1–M3 沒有親自走一遍；網頁介面也沒有實際操作。
- 作廢還原在超限列上的行為。
- 空資料庫與跨入口一致沒有做滿 100 組。
- `db:redact` 私密整理是否重現 M3，只從共用的 `hide()` 推論。
- L3 沒有做反例；報告的兩種拒絕訊息沒有照做一次。
- 錯版 9–12 漏抓，但沒有逐一做出會造成錯誤的反例。
- 沒有跑完整測試套件，依任務書由主會話驗收。
