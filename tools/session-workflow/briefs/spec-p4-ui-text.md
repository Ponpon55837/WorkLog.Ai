# 介面文字修正（第四階段最後一件文字，#730）
基底：`claude/phase4-stack-3` 最新；在 `claude/docs18-text` 上做。只改文字與它的測試，不改版面與行為。
1. `projects.theApiServerMakesOne`：「每個 UTC 日自動備份一次」和程式不符（`backup.ts` 的 isBackupDue 用伺服器所在電腦的日期）。兩種語言都改成「每天自動備份一次」的意思。
2. 同一狀態兩種字：「未註冊」（manage.recordUnregistered）與「未加入」（status.unregistered）。先列出每個出現處與建議用哪個，附圖；選定前不改這一項。
3. 「請在專案頁重新選擇檔案」與 attention.detail.toBackfill：現在的位置是「備份與還原」，改成正確的位置。
4. 介面仍出現 registry（dashboard.addALocalProjectTo、projects.*、Session 編輯的說明等）。用 `git grep -n registry -- apps/web/src/i18n` 全部列出，改成使用者看得懂的字，兩種語言一致。
5. 「補填／回補／補上缺的資料」「熱點／常改的檔案」混用；knowledge.agentReviewIntro 寫「拒絕」但按鈕是「推翻」。統一成畫面上按鈕用的字。
6. 手冊、README、發行說明引用到的同一句一起改。
驗收：兩種語言鍵一致、介面語言測試、受影響的網頁測試與 E2E 通過；逐句列「原文 → 新文 → 為什麼」；改到的畫面附淺色、深色、手機寬度截圖。
規則模型：無新規則（只改文字）
