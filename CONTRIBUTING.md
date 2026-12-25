# 貢獻指南

感謝協助 Work Intelligence。此專案使用 pnpm workspace；請只用 `pnpm` 管理套件與執行 scripts，不要使用 npm CLI。

## 開發環境

需求：Node.js 24.24.0 以上的 24.x，或 26.15.1 以上（22、23、25 不支援）及 `package.json` 指定版本的 pnpm。

```sh
pnpm install
pnpm build
pnpm dev
```

`pnpm dev` 啟動 Web 開發 server 與 REST API；正式模式則用 `pnpm build` 後執行 `pnpm start`。架構、資料契約與每個 package 的界線見 [docs/architecture.md](docs/architecture.md)。

### Web UI 變更

任何修改 `apps/web` 內 Vue、TypeScript 或 CSS 前，先讀：

- [worklog-ui skill](.agents/skills/worklog-ui/SKILL.md)：設計 token、元件目錄、頁面與無障礙規則。
- [worklog-web-code-style skill](.agents/skills/worklog-web-code-style/SKILL.md)：Vue、TypeScript、CSS、Pinia store 與 query key 規範。

介面文字不寫在程式碼裡：在 `apps/web/src/i18n/locales/zh-TW.json` 與 `en-US.json` 以同一個語意 key 加上繁中與英文，再用 `t("區域.key")` 引用；測試也用 key 取字（E2E 用 `tests/e2e/helpers/i18n.ts`）。漏翻、key 不一致或寫死中文時 `pnpm test`／`pnpm typecheck` 會失敗。介面只有深色，新顏色在 `packages/ui-tokens/tokens.css` 定義 token。送出前請在兩種語言下各看一次畫面。

### 程式碼擺放順序

所有檔案都依 [worklog-code-layout skill](.agents/skills/worklog-code-layout/SKILL.md) 的固定順序擺放：Vue `<script setup>`、Pinia store、composable、後端模組與 class、測試各有固定的區塊順序，而且變數一律先宣告後使用。`pnpm lint` 會用 ESLint（`no-use-before-define`、`vue/define-macros-order`）與 `scripts/sfc-layout.mjs` 檢查；`node scripts/sfc-layout.mjs --fix <檔案>` 可以自動重排不符合順序的元件。

### Storage、server 與 MCP 變更

任何修改 `packages/`、`apps/server`、`apps/mcp` 前，先讀 [worklog-backend skill](.agents/skills/worklog-backend/SKILL.md)：service 分工、migration 與交易、錯誤代碼、MCP 工具定義、效能規則（先量測再優化、每個讀取路徑都要有效能門檻），以及新資料表或欄位必須納入匯出、匯入與專案刪除的規則。

每個新 migration 都需要「前一版 schema」的升級樣本：把發行該版的 commit 加進 `scripts/generate-upgrade-fixtures.mjs` 的 `SOURCES`，手動執行 `node scripts/generate-upgrade-fixtures.mjs`（需要網路），再提交 `tests/fixtures/upgrade/` 下新的 `schema-<N>.sqlite` 與 `manifest.json`。`tests/storage/upgrade-samples.test.ts` 的守門測試會在最新樣本落後 `LATEST_SCHEMA_VERSION` 時失敗。

## 實作規則

- 新邏輯放在獨立模組，`store.ts` 只保留轉接與既有 public API 相容層。
- 外部輸入以 Zod schema 驗證；錯誤以穩定類別回應，不把 stack trace、SQL 或內部例外訊息送給使用者。
- 重用共用 helper 與既有契約，不複製貼上相同實作。
- 預設不讀取或保存 workspace。任何會接觸專案檔案的流程都要維持明確 opt-in 與 path boundary。
- hook 使用使用者全域設定；不要新增單一專案 Work Intelligence hook，也不要修改使用者的 Agent 設定。
- 測試資料使用虛構合成內容。不要讀寫 `data/work-intelligence.sqlite` 的實際資料；若確有必要以實際 schema 驗證，先用 `sqlite3 -readonly` 複製資料庫，並只在複本上操作。

## 逐步健康檢查

依序執行，每一步成功後才進到下一步；遇到失敗先修正，不要把後續命令當成通過：

```sh
pnpm build
pnpm test
pnpm typecheck
pnpm test:coverage
pnpm test:e2e
```

`pnpm check:unused-exports`（CI 的 Lint and format 步驟會跑）用 knip 檢查沒有人使用的 export：新增的 export 必須被 app 入口、script 或套件匯出用到（測試不算入口）；只有測試用的 helper 在註解中加上 `@internal test-only`，不要改 `knip-baseline.json`（它只會變少）。

`pnpm test` 包含 lint、Prettier 檢查與各 workspace 單元測試。E2E 使用獨立暫存資料庫。診斷命令是 `pnpm check`（舊名稱 `pnpm run doctor` 仍可使用）；pnpm 11 的 `pnpm doctor` 是套件管理器保留命令。

## 分支與 Pull Request

1. 從最新 `main` 開始，每個交接項目使用獨立分支與獨立 PR。
2. PR 說明要交代設計取捨、刻意未做的項目及逐步驗證方式；列出哪些命令成功與任何限制。
3. 新增固定閱讀文字的 PR（核心 skill、`work_get_context` 與 `work_finalize_session` 兩份必讀契約、操作索引、伺服器 instructions、tools/list），說明中要寫明為什麼這段文字不能由強制阻擋、自動處理、事實注入、按需 guide 或回條提示承擔，並附 `agent-reading-budget` 測試印出的前後字元數。
4. 確認 CI 對應 PR 最新 commit，所有必要檢查均為 success 後才合併。
5. 使用 merge commit；不要 squash。合併後刪除工作分支。

## 工作記錄

每完成一段長任務，就把工作記錄保存到 Work Intelligence；有明確開始時間時填入 `startedAt`。摘要須區分成果、範圍、決策、驗證與狀態／未結項。保存之前先確認專案狀態；只有使用者已授權為「記錄中」時才保存。全域 hook 只是提醒，不會代替保存工作記錄。
