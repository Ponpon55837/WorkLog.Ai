# 移除 plugin 的實測（#728）

基準：`4110388ab06d4d0da393348289e87205dbbbb6dc`。這裡只有實測腳本與一個原型補丁，不是產品檔。

## 檔案

| 檔案 | 用途 |
|---|---|
| `0001-move-entry-scripts.patch` | 把 `plugins/work-intelligence/scripts/` 裡三支共用檔（各有 `.d.mts`）搬到 `scripts/entry/`，改寫所有匯入 |
| `migrate.mjs` | 用真的 Claude Code、Codex 與 App launcher，在假家目錄走「plugin → 移除 → App 設定」 |
| `git-marketplace.mjs` | repo 拿掉 plugin 之後，從 git 加入 marketplace 的人會遇到什麼；各移除指令留下什麼 |
| `hosts.mjs` | 上面兩支共用：啟動 CLI，數出載入的 MCP server、工具、skill 與提醒 hook |

兩支腳本不呼叫模型：Claude Code 連到 127.0.0.1 上的假 Messages API，Codex 只用 app-server 協定查詢。所有設定都在暫存的假家目錄，結束後刪除。

## 重跑

```bash
git archive 4110388ab06d4d0da393348289e87205dbbbb6dc --prefix=old/ | tar -x -C <暫存>
pnpm install --frozen-lockfile && pnpm build
node scripts/desktop-runtime-spike/build.mjs --runtime node --out <暫存>/runtime
node docs/experiments/plugin-removal/migrate.mjs --claude <claude> --codex <codex> \
  --plugin-checkout <暫存>/old --runtime-root <暫存>/runtime --scratch <暫存>
node docs/experiments/plugin-removal/git-marketplace.mjs --claude <claude> --codex <codex> \
  --plugin-checkout <暫存>/old --runtime-root <暫存>/runtime --scratch <暫存>
```

`ok` 與 `FAIL` 行有預期值，`info` 行只列出觀察。實測版本：Claude Code 2.1.358、codex-cli 0.180.0、Node.js 26.15.1、Linux。Windows 與 macOS 沒有測。

## 套用補丁

```bash
git apply --3way docs/experiments/plugin-removal/0001-move-entry-scripts.patch
```

- **要排在移除 plugin 之後。** `launch.mjs` 用 `./desktop-integration.mjs` 匯入同資料夾的檔案，而且 plugin 會被複製到 Agent 的快取，不能匯入 plugin 外面的檔案。直接套在基準上，plugin 的測試會失敗。
- **補丁把 `MCP_LAUNCHER_VERSION` 從 3 升到 4。** `apps/mcp/src/launcher.ts` 的匯入路徑改變，編譯結果的雜湊也跟著變；`tests/mcp/launcher-identity.test.ts` 要求升版並記錄新雜湊。從 checkout 執行的 MCP 在更新後要重新連線一次。
- 補丁沒有改註解裡「plugin scripts」的說法，也沒有刪只有 `launch.mjs` 用到的 hook 模式。
