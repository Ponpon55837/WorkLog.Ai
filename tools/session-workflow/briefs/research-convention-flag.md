# 前例：使用者設的標記，換機與撤銷時怎麼走（專案慣例標記，2026-12-30）

全部只讀到搜尋摘要；引用前打開原文。

| 前例 | 做法 | 對我們的意思 | 來源 |
|---|---|---|---|
| VS Code 設定同步 | 只有「值跟這台機器有關」的設定（machine、machine-overridable）預設不同步；清單可改 | 「留在本機」要有理由：值只對這台有意義。慣例標記說的是專案，不是機器 | code.visualstudio.com/docs/configure/settings-sync（摘要） |
| Anki | 每個物件各自合併；能合的照最後改的時間，不能合的才問 | 一般做法是逐物件合併，不是留本機 | docs.ankiweb.net/manual/syncing（摘要） |
| Joplin | 筆記衝突時留副本，遠端取代；屬性怎麼合沒查到 | 衝突要看得見 | joplinapp.org/help/apps/conflict（摘要） |
| 觀察移除集合、啟用優先旗標 | 移除只取消它看過的加入；同時加入的留下 | 有版本向量就能分辨「沒看過」和「看過後拿掉」，不必猜 | arxiv.org/pdf/1805.06358、2310.18220（摘要） |
| Google Drive 還原 | 還原只是把 trashed 設回 false，其他欄位沒動（由 API 推得） | 撤銷應回到撤銷前的樣子；標記若在取代時被清掉，撤銷就要還 | developers.google.com/workspace/drive/api（摘要、推論） |

沒查到：Linear、Notion 還原後標記的行為；Joplin 屬性層的合併。
