# 分岔與證據（#722、#615）設計原型

基準 `6132d54dc06164c3b3de9e9937503ad32c00eedb`。這裡只有原型與模型，產品改動都以 patch 附上，沒有套用。資料全是虛構的。

- `fork-model.mjs`、`evidence-model.mjs`：兩台電腦、短歷史的窮舉模型。真值由操作日誌算出，不讀被檢查的欄位。
- `run-model.mjs [深度]`：跑正確規則與每個錯版；`model.out` 是深度 6 的輸出（約 12 秒）。
- `cost.mjs`：1,000 與 20,000 筆的成本；`WI_PRODUCT_ROOT` 指向套用 patch 並建置過的 checkout；輸出在 `cost.out`。
- `reproduce.out`：`origin/claude/w2-census:docs/experiments/w2-census/{722,615,lib}.mjs` 在基準與套用 patch 後的結果。615 仍有一列 FAIL：那支腳本不帶更正欄位，設計上不會自動復活。
- `0001`、`0002`：#722。`0003`：#615 第一步。`0004`：#615 第二步（原地更正）。依 0001、0003、0004、0002 的順序套用；兩題也可各自單獨套用。

`0001` 照已裁定的「直接後繼」規則寫。模型另外檢查了較寬的「活分支」規則，兩者的差別見 `model.out` 第二行。

## 四個 patch 全套用後的既有測試

storage 449 檔、mcp 88、server 102、web 125、schema 17、core 20，失敗 4 件，都是要求新寫法登記分類的清單測試，原型沒有替它們改期望值，實作時要逐筆登記：

- `stored-json-shapes.test.ts`：`knowledge_audit` 快照多一個名稱（`keptSuccessorIds`）。
- `window-registry.test.ts`：`NAMED_LIMIT` 要登記。
- `version-rank-scan.test.ts`：更正證據的 UPDATE 與 `redaction_count`。
- `adv675-p6-inventory.test.ts`：更正證據多一次 `redactStoredValue`。
