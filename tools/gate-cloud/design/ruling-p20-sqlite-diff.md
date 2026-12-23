# P2-0 有界差分素材：處置（12-23，主會話）

來源：claude/p20-sqlite-diff 38efdfe5（起點 03ad2e7f）；報告 redesign/cloud/review-p20-sqlite-diff.md。
主會話重跑（Node 24.24.0）：verify 25 過；mutants、work、raw-vs-distinct 結束碼 0。random（200 種子）未重跑。
優先順序：本檔 > ruling-p2-rebuild.md > advice-p2-design-v2-disposition.md > ruling-p2-design-v2.md > advice-p2-design-v2.md（只在下列各點）。

1. 採納。`owners(P) = ⋃ 所有依擁有者存放的投影表的擁有者`，必含 `projection_skips`。由表宣告推出，不手列。
   最小反例：F 已無 s，P 只剩 s 的 oversized 標記 → 只掃路徑列就永遠 partial。
2. 採納，不加欄位。`build_cursor` 沿用 v2 的階段前綴，每個階段都有自己的值，含「追平」；NULL ⟺ 還沒開始列舉。
   不可由 last_revision = build_from 推「已列舉完」（重建前已追平時兩者本來就相等）。
3. 採納，取代 v2 4.1「json_each … LIMIT K+1 兩欄各自先數，不解析整份」（實測：LIMIT 1 仍解析全文，故前提不成立）。
   `b = octet_length(兩欄合計)`；`b > B → oversized，不解析`；否則邊走邊去重，出現第 K+1 個相異路徑就停。
   `oversized ⟺ b > B ∨ n(e) > K`，n(e) 是去重後筆數；預算以 b 扣款。U3 不變（不切片）。
4. B 不可用 MAX_STORED_CHANGED_FILES_JSON_BYTES（那是讀取端 200 條的量）。素材提的 B ≈ 9.66 MB 是「不誤判合法 finalize」的下限，
   不是已證明的持鎖安全值。P2-0 開工量一筆 b = B 的解析持鎖時間：不超過持鎖預算才用；超過就取較小的 B，
   並把「合法但超長的 Session 會顯示不完整」寫成已知限制（外部複核：不得報 complete）。
未證明：正式框架、Windows／macOS、真實資料上的 b 分布（只在本機量，不外流）。
