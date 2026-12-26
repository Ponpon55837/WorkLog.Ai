# 匯入新舊 第三輪顧問意見

建議「照修」，不要停在現狀，也不要退回起點。M2 改 `<>`、M1 採用（內容要含決策來源）、L2 順手收。M3 不是一行，但「較新者勝時，內容相同也照版本採用檔案那份」是一行，建議這輪收這一半；合併策略那一半列為限制並改 CHANGELOG。

模型另外找到一個任務書沒列的反例（N1，讀碼＋模型，未在真實建置實測）：對方那份的內容時間是 NULL 時，匯入判為相同而略過，「只改決策來源」即使版本前進也傳不過去，而且不回報。所以 M1 的來源條款單獨做不會生效，要搭配上面那一行。

沒有改產品、沒有推送。基準的建置在這個容器失敗（建置標記競爭），我沒有重試，所以修法都沒有套到真實程式碼上跑。

## 定案式子

令 `C(s)` = `contentDiffers` 比較的欄位 ∪ 決策列的（id、位置、文字、來源、是否退役），`v = max(created_at, content_updated_at ?? updated_at, voided_at)`。

```
自己的寫入   (C,v) → (C′, C′≠C ? max(now, v+1ms) : v)        一個交易算一次
旁邊的寫入   (C,v) → (C, v)
升級         (C,v) → (C, v)，v 以起點的判斷（updated_at）為準
匯入         C 相同：v′ = max(v, v檔)，不回報衝突
             C 不同：v檔 > v 採用（較新者勝）或回報（合併）；v檔 < v 保留；相等回報衝突
```

這是混合邏輯時鐘的三條規則。三個反例各違反一條：

| 反例 | 違反的規則 |
|---|---|
| M1 | 沒有事件卻前進 |
| M2 | 非事件改了時鐘 |
| M3、N1 | 收到時沒有取 max，而且「相同」的判斷沒涵蓋整個 C |

所以是同一條式子、三個不同的程式位置，不是同一個程式根因。

## 逐條裁定與最小改法

**M2：採用 `<>`。**
- 位置：`schema-migrations.ts` 第 78 版，`WHERE content_updated_at <> updated_at`。
- 我原本推論 `<>` 和「全部清空」等價，模型否定了：全部清空後兩邊都是 NULL，匯入一律略過，反例更多（兩台 116,112 對 84,456）。保留非 NULL 才比得出新舊。
- 要補的測試：升級後每一列 `COALESCE(content_updated_at, updated_at) = updated_at`；樣本加一筆完成時間超前的。

**M1：採用，內容含決策來源。**
- 位置：`session-record-service.ts` 的 `applySummary`、`applyWorkSummary`。
- 摘要：`content: applied.value !== currentRow.summary`。
- 工作摘要：寫入前後各讀一次 `work_summary_json` 與決策列投影，不同才 `content: true`。
- 重送相同決策不會換 id（`replaceSessionDecisions` 依文字配對保留原列，讀碼），所以原樣重送確實是內容不變。
- 來源送 `unspecified` 時保留舊值，不算變動。

各情況的算法：

| 情況 | 算法 |
|---|---|
| 隱藏副本 | 只改歷史列的副本、`C` 不變，不前進；選取使遮蔽後文字不同，前進 |
| 遮蔽次數 | 不在 `C`，重送含機密的原文只加次數，不前進；匯入取較大值，兩邊次數可不同 |
| 冪等重送（同鍵） | 在寫入前就回放，不寫入 |
| 新鍵、同內容 | 多一列歷史，算旁邊的寫入 |
| 網頁一次存多欄位 | 目前每欄各前進一次（L1），無害；要符合式子就在 `saveSessionEdits` 交易開頭讀一次、結尾比一次，重用 `contentDiffers` 與 `sessionColumns` |

**N1 與 M3（較新者勝）：一行。**
- 位置：`project-data-transfer.ts` 的 `planExistingRow`，相同就略過的那個判斷。
- 改法：`sessions`、策略是 `newer-wins`、`versionRank(檔案) > versionRank(本機)` 時不略過，往下走既有的「較新 → update」。重用 `versionRank`，決策列靠既有的 `followUpdateIds` 跟著檔案。
- 影響：
  - 冪等：第二次匯入版本相等，照舊略過。
  - 寫入量：升級後第一次較新者勝同步，凡對方 `updated_at` 較晚的舊列各多一次 update，一次性；匯入結果的「更新」筆數會包含內容沒變的列。
  - 修訂號：`content_updated_at` 屬 `other` 類，動資料修訂號，不動 `content_seq`（讀碼）。
  - 知識頁來源：`sessionContentDiffers` 只看 `value` 類欄位，內容相同不會讓頁面過期（讀碼推論，要實測）。
- 代價：舊列被連結墊高的版本會經第三台傳開。直接同步本來就是這個結果，只是變成與路徑無關。

**M3（合併策略）：這輪不收，列限制。**
- 合併時內容相同、兩邊內容時間都有值且不同，會回報「檔案內容較新」的假衝突（讀碼＋模型，無偏差就會發生，條件是改了又改回）。
- 要收需要新的「只抬版本」寫入，且要先確認決策列也相同，不是一行。
- CHANGELOG 那句改成「排在這台存的那一版之後」。

**L2：收，兩行。**
- 位置：同函式 `redaction_count` 取大值的旁邊。
- 改法：`row.content_updated_at ??= row.updated_at; row.updated_at = 較晚者(current, row)`。先補值再取大，版本不變。
- 讀者：`session-repository.ts:983` 的「有更新過」是 `updated_at > created_at + 60 秒`，另有 `updatedIn` 範圍篩選。倒退會漏掉本機較晚的連結。

## 三個選項

| 選項 | 判斷 |
|---|---|
| 停止、照現在合併 | 不行：M2 是這輪造成的退步，一個符號就能修 |
| 退回起點 | 不行：紅隊隨機歷史起點遺失 41、錯蓋 35，基準 0 |
| 照修 | 建議。M1、M2、L2 都是局部改動；那一行不加新機制，走既有 update 路徑 |

## 對第四階段

不綁手。這輪做的是混合邏輯時鐘的本地規則與接收規則的一半；第四階段加節點識別或因果資訊時，`C` 的定義與「只隨內容變動」可原樣沿用。舊列版本等於 `updated_at` 加上時鐘偏差的反例（模型 14,404）任何規則都收不掉，屬第四階段。

## 模型輸出

```
【本輪建議的規則（M1＋M2 修、L2、M3 不動）】只看無偏差
  兩台 新版：反例 2928｜狀態 271453｜內容相同卻回報衝突 2928
  三台 新版：反例 1496｜狀態 346201｜內容相同卻回報衝突 1476、錯蓋 12、遺失 8
  兩台 舊版升級：反例 84456｜狀態 542904｜內容相同卻回報衝突 6264、遺失 55624、未回報的不收斂 20488、合併未回報 2080
  三台 舊版升級：反例 565096｜狀態 923200
窮舉結果：反例 653976｜狀態 2083758
【加上一行改法】無偏差四個世界合計 反例 24184｜狀態 2083758（剩下的全在合併策略）
  全部世界（含偏差）：反例 80645｜狀態 3244316
【完整的格】新版資料含時鐘偏差
窮舉結果：反例 0｜狀態 1235308
  舊版升級無偏差：反例 0；舊版升級＋時鐘落後：反例 14404
錯版：紅 7（共 8）
```

- 程式印的是「紅 8」。其中「版本相同時直接採用檔案」的 14,404 個反例和完整的格的殘餘數字相同，等於沒抓到，所以我算 7。模型的時間不會同毫秒，產生不了平手。
- 舊版升級的遺失與不收斂，例子都是 N1：`舊0連結 → 全部升級 → 1改來源 → 1→0 nw`，0 那份內容時間是 NULL，略過。
- 新版無偏差的錯蓋與遺失是暫時的：合併時看過相同內容但沒抬版本，之後被較舊的一份蓋過，再同步一輪會回來。

## 模型全文（model.mjs）

```js
const BASE = { noopAdvance: false, originAdvance: true, upgrade: "ne", editNowOnly: false, sideAdvance: false,
  sideNoMaterialize: false, tiePicksFile: false, join: "none", keepMaxUpdated: false };
const ver = (r) => Math.max(r.cr, r.u ?? r.up);
const said = (r) => r.c * 10 + r.d;
function ownAdvance(R, r, now) { r.u = R.editNowOnly ? now : Math.max(now, ver(r) + 1); r.up = now; }
function sideWrite(R, r, now) {
  if (R.sideAdvance) { r.u = Math.max(now, ver(r) + 1); r.up = now; return; }
  if (!R.sideNoMaterialize) r.u = r.u ?? r.up;
  r.up = now;
}
function importRow(R, f, l, strategy) {
  const rf = ver(f), rl = ver(l);
  const take = () => { const up = R.keepMaxUpdated ? Math.max(l.up, f.up) : f.up;
    l.c = f.c; l.d = f.d; l.u = R.keepMaxUpdated ? (f.u ?? f.up) : f.u; l.up = up; l.cr = f.cr; };
  if (R.join === "full") {
    if (f.c === l.c && f.d === l.d) { if (rf > rl) l.u = rf; return false; }
  } else if (f.c === l.c && (f.u === null || l.u === null || f.u === l.u)) {
    if (R.join === "nw" && strategy === "nw" && rf > rl) take(); // 一行改法（model2.mjs）
    return false;
  }
  if (rf > rl) { if (strategy === "nw") { take(); return false; } return true; }
  if (rf < rl) return false;
  if (R.tiePicksFile && strategy === "nw") { take(); return false; }
  return true;
}
function run(R, k, D, skew, legacy) {
  const st = { states: 0, bad: 0, kinds: {}, sample: {} };
  const note = (kind, log) => { st.bad++; st.kinds[kind] = (st.kinds[kind] ?? 0) + 1; st.sample[kind] ??= log.join(" → "); };
  const clone = (rows) => rows.map((r) => ({ ...r }));
  const starts = [];
  if (!legacy) starts.push({ rows: Array.from({ length: k }, () => ({ c: 0, d: 0, u: 0, up: 0, cr: 0 })), hist: Array(k).fill(0), g: 1, log: ["新版建立"], nid: 0 });
  else for (const ahead of [0, 450]) for (let sides = 0; sides < 1 << k; sides++) for (let ed = -1; ed < k; ed++) {
    const rows = [], hist = Array(k).fill(0), log = [`舊版 完成時間+${ahead}`];
    for (let i = 0; i < k; i++) {
      const r = { c: 0, d: 0, up: 0, cr: 0, le: null };
      if (sides >> i & 1) { r.up = 100 * (i + 1) + skew[i]; log.push(`舊${i}連結`); }
      if (ed === i) { r.c = 1; r.up = 100 * (k + 1) + skew[i]; r.le = r.up; hist[i] = 1; log.push(`舊${i}修改`); }
      const u42 = Math.max(r.cr, r.cr + ahead, r.le ?? -Infinity);
      const before = Math.max(r.cr, r.up);
      r.u = R.upgrade === "all" ? null : R.upgrade === "lt" ? (u42 < r.up ? null : u42) : (u42 !== r.up ? null : u42);
      delete r.le;
      if (ver(r) !== before) note("升級改了判斷", [...log, `升級${i}: 版本 ${ver(r)} ≠ 起點 ${before}`]);
      rows.push(r);
    }
    log.push("全部升級");
    starts.push({ rows, hist, g: k + 2, log, nid: 1 });
  }
  const sup = (a, b) => (a & b) === b;
  function doImport(rows, hist, x, y, strategy, log) {
    const cx = said(rows[x]), cy = said(rows[y]), hx = hist[x], hy = hist[y];
    const conf = importRow(R, rows[x], rows[y], strategy), now = said(rows[y]);
    if (now !== cx && now !== cy) note("混出第三種內容", log);
    if (cx === cy) { if (conf) note("內容相同卻回報衝突", log); if (now !== cy) note("錯蓋", log); hist[y] = hx | hy; return conf; }
    const xs = sup(hx, hy), ys = sup(hy, hx);
    if (xs && !ys) { if (strategy === "nw") { if (now !== cx) note("遺失", log); } else if (now !== cy || !conf) note("合併未回報", log); }
    else if (ys && !xs) { if (now !== cy) note("錯蓋", log); }
    if (now === cx) hist[y] = hx;
    return conf;
  }
  function finish(s) {
    const rows = clone(s.rows), hist = [...s.hist]; let conf = new Set(); const log = [...s.log, "收尾互匯"];
    for (let r = 0; r < 3; r++) { conf = new Set(); for (let x = 0; x < k; x++) for (let y = 0; y < k; y++) if (x !== y && doImport(rows, hist, x, y, "nw", log)) conf.add(y); }
    if (new Set(rows.map(said)).size > 1 && conf.size < k) note("未回報的不收斂", log);
  }
  function step(s, depth) {
    st.states++;
    if (depth === D) { finish(s); return; }
    const t = 100 * s.g;
    for (let i = 0; i < k; i++) {
      const now = t + skew[i];
      for (const op of ["修改", "改來源", "原樣重存", "旁邊寫入"]) {
        const rows = clone(s.rows), hist = [...s.hist], r = rows[i], v0 = ver(r), c0 = said(r); let nid = s.nid;
        const log = [...s.log, `${i}${op}@${now}`];
        if (op === "修改") { r.c = (r.c + 1) % 2; ownAdvance(R, r, now); hist[i] |= 1 << nid++; }
        else if (op === "改來源") { r.d = 1 - r.d; if (R.originAdvance) ownAdvance(R, r, now); else sideWrite(R, r, now); hist[i] |= 1 << nid++; }
        else if (op === "原樣重存") { if (R.noopAdvance) ownAdvance(R, r, now); else sideWrite(R, r, now); }
        else sideWrite(R, r, now);
        if (said(r) !== c0 && !(ver(r) > v0)) note("內容變了版本沒前進", log);
        if (said(r) === c0 && ver(r) !== v0) note("內容沒變版本卻動了", log);
        step({ rows, hist, g: s.g + 1, log, nid }, depth + 1);
      }
      for (let x = 0; x < k; x++) if (x !== i) for (const strategy of ["nw", "merge"]) {
        const rows = clone(s.rows), hist = [...s.hist], log = [...s.log, `${x}→${i} ${strategy}`];
        doImport(rows, hist, x, i, strategy, log);
        step({ rows, hist, g: s.g + 1, log, nid: s.nid }, depth + 1);
      }
    }
  }
  for (const s of starts) step(s, 0);
  return st;
}
const WORLDS = [
  ["兩台 新版 無偏差", 2, 5, [0, 0], false], ["兩台 新版 時鐘落後", 2, 5, [0, -250], false],
  ["三台 新版 無偏差", 3, 4, [0, 0, 0], false], ["三台 新版 時鐘偏差", 3, 4, [0, -250, 130], false],
  ["兩台 舊版升級 無偏差", 2, 4, [0, 0], true], ["三台 舊版升級 無偏差", 3, 3, [0, 0, 0], true],
  ["兩台 舊版升級 時鐘落後", 2, 4, [0, -250], true],
];
// 每組規則對每個世界呼叫 run(R, k, D, skew, legacy) 並加總。
// 規則組：本輪建議 = {...BASE, keepMaxUpdated:true}；一行改法再加 join:"nw"；完整的格 join:"full"。
// 錯版（疊在完整的格上）：noopAdvance、upgrade:"lt"、originAdvance:false、editNowOnly、sideAdvance、
//   sideNoMaterialize、tiePicksFile；M3 錯版是 join:"none" 對新版四個世界。
```

模型沒涵蓋：作廢、舊匯出檔直接匯入、同毫秒、兩筆以上工作紀錄、待辦。

## 必測反例（真實建置）

1. N1：兩台從 1.7.36 升級，A 有舊連結（內容時間被清成 NULL），B 只改一條決策的來源，互匯（較新者勝）。期望兩台來源相同。
2. M3：紅隊 `skew.mjs`，套一行改法後期望 B 的修改留下。
3. 假衝突：A 改標題再改回，B 用合併匯入。目前預期回報衝突（列限制時寫進去）。
4. M2：紅隊 `old.mjs` 第 8 案，`<>` 後期望 B 的標題。
5. M1：紅隊 `noop.mjs` 前三案，加「相同文字、不同來源」，期望前進。
6. 一行改法後，內容相同的 update 不讓知識頁過期、第二次匯入零寫入、`updated_at` 不倒退。
7. `saveSessionEdits` 改了又在同一次存回原值，不前進（若做交易級比較）。

## 錯版清單

| 錯版 | 模型反例數 | 抓到 |
|---|---|---|
| M1 原樣重存也前進 | 972,532 | 是 |
| M2 升級只清 `<` | 1,118,474 | 是 |
| 只改決策來源不前進 | 2,329,981 | 是 |
| 自己的寫入只用現在時間 | 233,500 | 是 |
| 旁邊的寫入也前進（起點） | 1,788,744 | 是 |
| 旁邊的寫入不補值 | 680,548 | 是 |
| M3 內容相同不取 max | 9,092 | 是 |
| 版本相同時直接採用檔案 | 14,404（與殘餘相同） | 否 |

## 四問

- **根因**：版本該是「只隨 `C` 變動、收到時取 max」的時鐘。M1 多前進，M2 被非事件改寫，M3 與 N1 是收到時沒取 max，且匯入的「相同」沒涵蓋決策列。
- **同類**：
  - M1：`touchSession(…content: true)` 共六處，只有摘要與工作摘要沒先比較。
  - M2：只有第 42 版回填一處來源。
  - M3、N1：`sameComparableColumns` 的 NULL 略過一處；合併策略的假衝突是同一類。
- **公式**：見定案式子。
- **有沒有為過關動測試**：沒有動任何檔案。`<>` 可能要改 `upgrade-samples` 的期望值，那是裁定的結果。

## 參考資料對照

三項都沒有在這次讀原文，憑既有知識寫。

- **LWW 暫存器（CRDT）**：相同點是狀態為（值、時間戳）、合併取時間戳較大者，合併要滿足交換、結合、冪等；不同點是這裡平手回報衝突而不靠節點編號決勝，合併策略也不自動採用。https://inria.hal.science/inria-00555588
- **混合邏輯時鐘**：相同點是 `max(now, v+1ms)` 就是本地事件規則，M3 缺的是接收規則；不同點是沒有獨立的邏輯計數與節點識別，舊列的時間還混了旁邊寫入。https://cse.buffalo.edu/tech-reports/2014-04.pdf
- **Git 內容位址**：相同點是「內容相同就是同一個東西」，原樣重存不產生新版本；不同點是 Git 靠父鏈判斷先後，這裡沒有祖先資訊，只能用時間。https://git-scm.com/book/en/v2/Git-Internals-Git-Objects

## 主張分級

| 主張 | 分級 |
|---|---|
| 三個反例各違反式子的一條 | 推論（模型佐證） |
| `<>` 與全部清空不等價，`<>` 較好 | 模型實測 |
| 重送相同決策不換 id | 讀碼 |
| N1：對方 NULL 時只改來源傳不過去、不回報 | 讀碼＋模型，未在真實建置實測 |
| 合併時相同內容會報假衝突 | 讀碼＋模型，未實測 |
| 一行改法收掉 N1 與較新者勝的 M3 | 模型實測；真實程式碼未跑 |
| 內容相同的 update 不讓知識頁過期 | 讀碼推論 |
| L2 會漏「有更新過」 | 讀碼 |
| 完整的格在新版資料含偏差下零反例 | 模型實測（深度 4～5） |

## 反例嘗試

1. 「`<>` 等於全部清空」：被模型推翻，已改結論。
2. 「M1 修好來源就會傳到」：被 N1 推翻，需要那一行。
3. 「M3 一定要時鐘偏差」：部分推翻。無偏差時有假衝突與暫時的錯蓋；永久遺失仍需偏差。
4. 「取 max 會擴大舊列的版本污染」：成立但不新增最終損失。舊檔 F（連結墊到 t9）、本機 L、第三台 C 在 t5 真的修改；L 匯入 F 後會蓋掉 C。C 直接匯入 F 本來就是同一結果。
5. 「重送相同決策會換 id，所以內容其實有變」：沒打破，依文字配對保留原列。
6. 「完整的格在舊資料加偏差也零反例」：打破，14,404 個，來自舊列版本等於 `updated_at`，不經匯入就發生，任何接收規則都收不掉。
7. 「遮蔽次數不同會造成不收斂」：次數不比較，兩邊可永遠不同，但不影響內容，沒打破。

## 前例搜尋紀錄

沒有做外部搜尋。必讀清單裡 `S/` 底下的檔案（入口對照表、前次顧問意見、盤點、研究、裁定）我讀不到，沒有參照。

## 未查

- 真實建置上的任何重現與修法。
- 現有測試在各修法下的結果。
- 一行改法對匯入計畫摘要（digest）、預覽筆數、效能基準的影響。
- 待辦在內容相同的 update 下的行為。
- M2 紅隊說「兩台都是舊標題」，但照我讀碼兩邊版本應該相等而回報衝突，這個落差沒有查清。
- 作廢、舊匯出檔匯入、同毫秒寫入沒有進模型。
- 1.7.x 實際在哪些寫入維護內容時間。
