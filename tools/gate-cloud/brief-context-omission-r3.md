# 任務：開工脈絡附標題，確定放得下才讀（雲端）

輪次：context-omission-impl 第 3 輪｜產品改動：有

不變式範圍：單點（只改 context-recall-service.ts 的 `nameMatched` 與它的上限；計數、保底、recall、search 都不動）

共用狀態：無（只讀，不改資料）；不屬 Phase 2–4

欄位讀者：不增減資料表欄位；`git grep -nE "nameMatched|titlesOf|getKnowledgeWithTrustMany|SELECT \*" -- packages/storage/src` 列全。

基準：f8382c9cc09f1ed65c16e6df6eeabbe29a96ac29
分支：claude/context-omission-3（從基準開，只推這個分支；S/ 與 redesign/ 的檔案你讀不到，需要的都寫在這裡）
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已在基準裡；都不影響。

## 退一步
退一步：可選的有逐格補規則、換成更簡單的上限、停止（不附標題）三種，選換成更簡單的上限。
- 停止也評估過：不附標題時 Agent 要多呼叫一次才知道漏了什麼，兩個既有測試守著這件事，所以不停止。這輪後若附標題再造成一次回答大小或讀取量問題，就拿掉標題，只留筆數與讀法。
- 依據：redesign/advice-context-omission-cost.md、redesign/research-context-omission-cost.md（重點都寫在下面）。

## 式子
```
附標題：每個清單依排名附前 min(2, 沒顯示的) 筆，兩個清單輪流，只用剩餘預算
讀取：先放一筆空標題試算；放不下 ⟹ 不讀、停止；放得下才讀，每個清單最多讀一次
Knowledge 的標題直接用信任讀取帶回的那一筆，不另讀
```

## 要做的（一個提交）
1. 照顧問的原型改寫 `nameMatched`（原型如下；裡面 1,300 的條件要刪，照專案寫法整理，能更短就更短）。
2. 刪掉 `CONTEXT_NAMED_OMITTED_CHARS`（1,300）這條規則，改成每個清單最多 2 個標題的具名常數。省略筆數、high、讀法、moreIds 不變。
   - 先確認 tests/mcp/response-size.test.ts 的 omitted ≤ 1,300 通過。**上限與測試不能改**；若 2 個仍超過，停下來回報實際數字，不要再加條件。
3. 文件與技能參考若寫「最多三個標題」就同步改（中英文，不用敬語與行話）；提到 1,300 的也刪掉。
```ts
const candidates = MATCHED_LISTS.flatMap(({ type, section }) => {
  const omission = context.omitted?.find((candidate) => candidate.section === section);
  if (!omission) return [];
  const shown = shownIds(context, type);
  const named = new Set([...(omission.ids ?? []), ...(omission.entries ?? []).map(({ id }) => id)]);
  const ids: string[] = [];
  for (const id of matched.matches.ids(type)) {
    if (ids.length + named.size >= CONTEXT_OMITTED_ID_LIMIT) break;
    if (!shown.has(id) && !named.has(id)) ids.push(id);
  }
  if (ids.length === 0) return [];
  let rows: Map<string, { title: string; flags: object }> | undefined;
  const load = (): Map<string, { title: string; flags: object }> => {
    if (rows) return rows;
    if (type === "knowledge") {
      // One read: the trusted record already carries the title.
      const trusted = this.store.getKnowledgeWithTrustMany(ids);
      rows = new Map(
        [...trusted].map(([id, record]) => [
          id,
          { title: record.title, flags: { ...staleFlags(record), ...(record.review ? { needsReview: true } : {}) } },
        ]),
      );
    } else {
      rows = new Map([...this.searchIndex.titlesOf(type, ids)].map(([id, title]) => [id, { title, flags: {} }]));
    }
    return rows;
  };
  return [{ omission, ids, load, loaded: () => rows !== undefined }];
});
const fitsWith = (rank: number): boolean =>
  (rank === 0 || JSON.stringify(context.omitted).length <= CONTEXT_NAMED_OMITTED_CHARS) &&
  servedLength(context) <= limit;
for (let rank = 0; rank < CONTEXT_OMITTED_ID_LIMIT; rank += 1) {
  for (const { omission, ids, load, loaded } of candidates) {
    const id = ids[rank];
    if (id === undefined) continue;
    const before = omission.entries;
    const restore = (): void => {
      if (before) omission.entries = before;
      else delete omission.entries;
      countMatched(context);
    };
    if (!loaded()) {
      // Before any read: the shortest entry this could become must fit, or the real one cannot.
      omission.entries = [...(before ?? []), { id, title: "" }];
      countMatched(context);
      const room = fitsWith(rank);
      restore();
      if (!room) return;
    }
    const row = load().get(id);
    if (!row) continue;
    omission.entries = [
      ...(before ?? []),
      { id, title: truncateAtSentenceBoundary(row.title, CONTEXT_PATH_ENTRY_TITLE_CHARS).text, ...row.flags },
    ];
    countMatched(context);
    if (fitsWith(rank)) continue;
    restore();
    return;
  }
}
```

## 測試
- 先變紅的測試：剩餘空間不足時，不執行讀標題與信任狀態的 SQL（數執行次數）；放得下時每個清單最多 2 個標題，而且是排名最前、沒顯示的。
- 錯版至少四個：先讀再試、每清單 3 個、只輪一個清單、標題拿掉過時標記；全部要變紅。
- 隨機歷史照上一輪的 2,400 個回答再跑一次：和基準相比，差異只能是「少第三個標題」「原本因 1,300 被擋的第二個標題現在出現」；筆數完全相同。

## 驗收
- `pnpm install --frozen-lockfile`、`pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 都 0；storage、mcp 的 `test:coverage`（逐一跑），desktop-core 整套、retrieval 與 scripts 測試；新測試在 Node 24.24.0 也跑一次。
- 官方量測在最後的提交上跑完整：`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`、`TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M,L --check --report=<檔>`、`TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`。放背景，不受單一指令時限。**每一格超出都列：登記值、起點 2c17a44c、現在、毫秒、多提供了什麼**；答案指紋不符的也逐格列原因。這張表會送去給使用者核准，不能漏格、不能用推估。
- 不改任何登記檔、上限或 body-differences。
- 不做前例研究：理由：設計與成本階段已查過，這輪只把讀取延後並簡化上限。

## 四問（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則 S/redesign/brief-principles.md（重點：根因、公式優先、不疊床架屋、能刪就刪、不為過關動測試、結果如實）。工作記錄 S/wi-q/context-omission-2-1226.out。先讀 `.claude/skills/worklog-backend`。

## 資源與固定規則
- 資源：可跑測試：整台機器都是你的；單一前景指令十分鐘內，長的放背景。Node 從 nodejs.org 下載並核對 SHA256。
- 只推 claude/context-omission-3。不開 PR、不留言、不派子代理、不建立工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。
- 提交訊息英文，寫原因與影響，寫「Not to be released on its own.」；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 開工脈絡省略 第三輪回報」：第一行分支與完整 SHA；提交；完整的核准表（每格登記值、起點、現在、多提供了什麼）；錯版表；改過期望值的測試逐條原因；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
