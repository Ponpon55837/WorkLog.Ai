# 素材重跑：三組實驗在新底座上的結果

輪次：素材重跑 第 1 輪｜產品改動：無

本任務不屬 Phase 2–4。

不變式範圍：單點（只確認既有素材在新底座的結果與登記一致）

資源：可跑測試：素材本來就要在建好的產品上執行。在雲端自己的容器裡執行；Node 用官方 v26.15.1（核對 SHASUMS256）；套件建置並行數 1；素材腳本依序跑。

基準：d2ce3ec3fc16532226d05a0cde47805d1a52944a
受測：024c4c8cf9d1719ad2cc6928290204e31489df85（分支 claude/exit-material-2；只比基準多 docs/experiments）。素材原本在 a32ce904b8f6ae713ba9b0f89b6b99eecbb9e7a6 上驗證。兩個底座的差別只有一件：巢狀寫入失敗時不再留下半筆（該提交範圍 `git log a32ce904..d2ce3ec3`）。

## 做什麼
1. checkout 受測 SHA，安裝、建置，worktree 保持乾淨。
2. 依各自 README 的指令完整重跑 `exit-upgrade-writes`、`exit-open-requests`、`exit-request-revival`：模型、錯版（每個錯版都要照登記變紅）、產品案例、baseline 比對。
3. `exit-e2e-flaky` 只重跑兩件：`--case knowledge-decision-review --repeat 3` 與 `--case refresh-cost --repeat 1`（Chromium），對照 README 的登記值。
4. 任何與登記不同的格子：先確認是不是底座造成的（同一支腳本在 a32ce904 上再跑一次對照），寫出最小差異與原因；不改素材、不更新 baseline。

## 原則與證據
照 S/redesign/brief-principles.md（儲存庫版 tools/session-workflow/brief-principles.md）。不做前例研究：理由：只重跑既有素材。WI：S/wi-q/kp-impl.out（本任務不使用）。
- 只用合成資料。不改產品、測試、素材；不推送、不留言、不開 PR、不派子代理、不建立其他工作階段。被拒的操作不繞過。紅了如實回報，不重跑到綠。
- 毫秒級波動不列為差異。

## 輸出
繁體中文，放在最後一則回覆，標題：`# 素材重跑結果 material-2`。內含：環境與兩個 SHA；每組素材的指令、結束碼、通過與已知缺口數、對登記的差異（沒有就寫「與登記一致」）；差異的原因與對照；## 主張分級；## 反例嘗試；## 未跑的項目與理由。
