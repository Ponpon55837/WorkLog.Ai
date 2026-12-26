type B = [title: string, detail: string, keys: string];
export interface Written { title: string; summary: string; themes: B[]; highlights: B[]; verification: B[]; risks: B[]; decisions: B[]; nextSteps: B[] }
const none = { themes: [], verification: [], nextSteps: [] } as Pick<Written, "themes" | "verification" | "nextSteps">;
export const NEW: [Written, Written] = [{
  title: "9 月 7 日至 9 月 13 日", summary: "潮位表的時間修正了，也能匯出成 CSV。寫這份報告時，搜尋索引的重建和離線草稿的衝突比較還沒通過驗證。", ...none,
  highlights: [
    ["潮位表的時間修正", "潮位表不再差一小時，跨日換日的地點也算對了。原因是用本機時間加減小時，遇到換日就錯。", "t1 t2 t3"],
    ["潮位表匯出成 CSV", "潮位表可以存成 CSV，第一列寫單位。", "t5 t6"],
    ["離線草稿", "草稿會先存在本機，沒有網路也不會遺失。兩邊都改過時並排給使用者比較，因為自動合併會悄悄蓋掉其中一邊。", "n1 n2"],
    ["搜尋索引", "搜尋已經改用新的索引，但重建變慢，先退回一半，再改成分批重建。", "n4 n5 n6"],
    ["匯入舊筆記", "舊筆記可以匯入，原本的標籤會留著。", "n8 n9"],
    ["地圖磚快取", "看過的地圖磚存在本機，滿了就先刪最久沒看的。", "m1 m2"],
    ["離線路線", "路線可以先下載，沒有訊號時照樣看得到。", "m3"],
    ["海拔剖面圖", "剖面圖改用取樣畫出來。逐點畫的版本沒有通過驗證。", "m4 m5"],
  ],
  decisions: [
    ["時間一律先換成 UTC 再算", "跨日換日時，本機時間會重複或跳過一小時。", "t3"],
    ["草稿衝突時讓使用者選，不自動合併", "自動合併會蓋掉其中一邊，而且看不出來。", "n2"],
    ["搜尋索引分批重建", "一次重建會讓搜尋停住。", "n5 n6"],
    ["快取和草稿都放在本機資料夾", "兩個專案都要能離線使用，不另外架服務。", "n1 m1"],
  ],
  risks: [["海拔剖面圖失敗的原因", "記錄沒有寫逐點畫為什麼失敗，只知道改用取樣後通過。", "m4 m5"]],
}, {
  title: "September 7 to September 13", summary: "The tide table shows the right times and can be exported as CSV. When this was written, the search index rebuild and the draft conflict compare had not passed verification.", ...none,
  highlights: [
    ["Tide table times", "The tide table is no longer an hour off, and places across the date line are right too. It added hours to local time, which breaks when the day changes.", "t1 t2 t3"],
    ["Tide table export", "The tide table can be saved as CSV, with the units in the first row.", "t5 t6"],
    ["Offline drafts", "Drafts are saved locally first, so nothing is lost without a network. When both sides changed, the person compares them side by side, because a merge would silently drop one side.", "n1 n2"],
    ["Search index", "Search runs on the new index, but rebuilding got slow; half was reverted and the rebuild now runs in batches.", "n4 n5 n6"],
    ["Import of old notes", "Old notes can be imported and keep their tags.", "n8 n9"],
    ["Map tile cache", "Tiles already seen are kept locally; when the cache is full, the least recently seen go first.", "m1 m2"],
    ["Offline routes", "A route can be downloaded ahead and read without a signal.", "m3"],
    ["Elevation profile", "The profile is now drawn from samples. The version that drew every point failed verification.", "m4 m5"],
  ],
  decisions: [
    ["Convert every time to UTC before computing", "Local time repeats or skips an hour when the day changes.", "t3"],
    ["Let the person choose on a draft conflict; no automatic merge", "A merge would drop one side without showing it.", "n2"],
    ["Rebuild the search index in batches", "Rebuilding at once stops search.", "n5 n6"],
    ["Keep the cache and the drafts in a local folder", "Both projects must work offline; no extra service.", "n1 m1"],
  ],
  risks: [["Why the elevation profile failed", "The records do not say why drawing every point failed, only that sampling passed.", "m4 m5"]],
}];
export const OLD: [Written, Written] = [{
  title: "2026-09-07 至 2026-09-13 週報（所有追蹤中的專案）", summary: "本週涵蓋 3 個專案、27 筆工作。潮汐命令列完成潮位時間修正與 CSV 匯出；紙船筆記完成離線草稿的本機儲存與舊筆記匯入，搜尋索引重建與草稿衝突比較驗證失敗；山徑地圖完成地圖磚快取與離線路線下載。",
  themes: [["潮位計算與匯出", "修正時區造成的一小時誤差，並提供 CSV 匯出。", "t1 t2 t3 t5 t6"], ["離線與搜尋", "草稿先存本機；搜尋索引改版後重建變慢，改為分批。", "n1 n2 n4 n5 n6"], ["地圖離線能力", "地圖磚快取、離線路線與海拔剖面圖。", "m1 m2 m3 m4 m5"]],
  highlights: [["潮位表時間修正", "潮位改以帶時區的時間計算，跨日換日通過驗證。", "t1 t2 t3"], ["CSV 匯出", "可匯出潮位表並附單位列。", "t5 t6"], ["舊筆記匯入", "支援匯入舊筆記並保留標籤。", "n8 n9"], ["地圖磚快取", "快取於本機並設有上限。", "m1 m2"], ["離線路線", "可下載路線供離線使用。", "m3"], ["其他改善", "月相欄、相依套件、指令說明、深色對比、錯字、縮放按鈕、公里單位與授權文字。", "t4 t7 t9 n7 n10 m6 m7 m10"]],
  verification: [["通過", "潮位跨日換日、月相欄、匯入、快取、取樣剖面圖等通過。", "t3 t4 n9 m2 m5"], ["部分通過", "CSV 未在 Windows 試算表開啟；離線路線未測斷線；深色主題未看列印。", "t6 m3 n7"], ["失敗", "草稿衝突比較、索引分批重建、海拔剖面圖初版。", "n2 n6 m4"], ["未執行或未提供", "潮位原因調查、附件預覽、GPX 測試資料未執行；指令說明未提供。", "t1 n11 m8 t9"]],
  risks: [["索引重建", "分批重建仍失敗，第二批卡住的原因未知。", "n6"], ["來源涵蓋範圍", "請求保存 27 筆，可用 27 筆，全部讀過。", "t1 t2 t3 t4 t5 t6 t7 t9 n1 n2 n4 n5 n6 n7 n8 n9 n10 n11 m1 m2 m3 m4 m5 m6 m7 m8 m10"]],
  decisions: [["時間一律換成 UTC", "跨日換日時本機時間會重複或跳過一小時。", "t3"], ["草稿衝突不自動合併", "自動合併會蓋掉其中一邊。", "n2"], ["索引分批重建", "一次重建會讓搜尋停住。", "n5 n6"], ["快取與草稿放本機資料夾", "兩個專案都要能離線使用。", "n1 m1"]],
  nextSteps: [["未結項", "Windows 試算表開啟匯出檔；離線路線續傳；附件預覽長圖；索引第二批卡住的原因。", "t6 m3 n11 n6"]],
}, {
  title: "Weekly report, 2026-09-07 to 2026-09-13 (all tracked projects)", summary: "This week covers 3 projects and 27 Sessions. Tide CLI fixed tide times and added CSV export. Paper Boat Notes delivered local draft storage and import of old notes; the search index rebuild and draft conflict compare failed verification. Trail Map delivered tile caching and offline route downloads.",
  themes: [["Tide computation and export", "Fixed the one-hour error caused by time zones and added CSV export.", "t1 t2 t3 t5 t6"], ["Offline and search", "Drafts are stored locally; the index rebuild became slow and moved to batches.", "n1 n2 n4 n5 n6"], ["Offline maps", "Tile cache, offline routes and the elevation profile.", "m1 m2 m3 m4 m5"]],
  highlights: [["Tide times fixed", "Tides use zoned times; date line cases pass.", "t1 t2 t3"], ["CSV export", "The tide table exports with a unit row.", "t5 t6"], ["Import of old notes", "Old notes import with their tags.", "n8 n9"], ["Tile cache", "Tiles are cached locally with a cap.", "m1 m2"], ["Offline routes", "Routes can be downloaded for offline use.", "m3"], ["Other improvements", "Moon phase, dependencies, command help, dark contrast, typos, zoom buttons, kilometres and licence text.", "t4 t7 t9 n7 n10 m6 m7 m10"]],
  verification: [["Passed", "Date line tides, moon phase, import, cache and the sampled profile.", "t3 t4 n9 m2 m5"], ["Partial", "CSV not opened on Windows; offline routes not tested with a cut-off; print output not checked.", "t6 m3 n7"], ["Failed", "Draft conflict compare, batched index rebuild, first elevation profile.", "n2 n6 m4"], ["Not run or not supplied", "Tide investigation, attachment preview and GPX data not run; command help not supplied.", "t1 n11 m8 t9"]],
  risks: [["Index rebuild", "The batched rebuild still fails; why the second batch stalls is unknown.", "n6"], ["Source coverage", "27 saved, 27 available, all read.", "t1 t2 t3 t4 t5 t6 t7 t9 n1 n2 n4 n5 n6 n7 n8 n9 n10 n11 m1 m2 m3 m4 m5 m6 m7 m8 m10"]],
  decisions: [["Times are converted to UTC", "Local time repeats or skips an hour across the date line.", "t3"], ["No automatic merge of drafts", "A merge would drop one side.", "n2"], ["Batched index rebuild", "Rebuilding at once stops search.", "n5 n6"], ["Cache and drafts in a local folder", "Both projects must work offline.", "n1 m1"]],
  nextSteps: [["Open items", "Open the export on Windows; resume offline routes; tall image preview; cause of the stalled batch.", "t6 m3 n11 n6"]],
}];
