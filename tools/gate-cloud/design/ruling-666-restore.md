# #666 還原位置：處置（12-23，主會話）
來源 claude/exit-restore-location d4d86db9（起點 f3fe4fba）；報告 redesign/cloud/review-exit-restore-location.md。主會話重跑：重現 3/3、驗收基準 13 綠 15 紅 0 差異、entries 結束碼 0。參考修正與 8 種錯版未重跑（沒有提交）。
1. 採納三條不變式（看備份要不要升級，不看目的地版本），取代任務書的式子。
2. 判斷點唯一：restoreDatabase 內，inspectSnapshot 之後、holdDatabaseName 之前；upgradeAllowed 必填。
3. CLI 與 App 一起擋。同一規則兩個入口，只擋一個等於沒擋。位置規則搬到兩者都依賴的套件（候選 packages/shared），不複製。
4. 不擴大到 maintain、MCP、API server 等直接升級入口：歸 #666 單一負責者。
5. 時程：Phase 1 出口之後、1.8.0 發布前；不插隊 A5、知識頁、#718。
先決：設計紅隊 H0。
