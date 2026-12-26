# 比對規則適用路徑的成本上限：前例與小實驗（r2）

**推薦**
1. 根因在比對器：它對每個路徑字元掃過整條樣式，一條樣式一條路徑要 `n × m` 步。換掉比對器，不加預算。
2. 換成「分層可達」比對器。`*` 樣式是線性；整體是 `(萬用字元段數+1) × n`。和現有比對器比了 867 萬組，差 0。
3. 還需要一個上限，但只看規則：每條樣式的萬用字元段數（星號段＋`?` 段）≤ 16，超過就把這條規則**標成略過**。不拒絕、不分批。
4. H1 不需要把一條規則切成小段。它保證不了「任何歷史都在 5 秒內」，見第 3、4 題的界線。
5. 複查指紋＝規則內容＋確認與反駁狀態＋之後每一筆相符 Session 的 `(id, 完成時間, 相符路徑)`，取雜湊。

- 受審提交 `012c40207`。Node 24.24.0、4 核、單機毫秒。
- 標「外推」的秒數是由小樣本乘出來的，沒有整組跑完。

## 1. 根因在哪一層

`applies-to-match.ts` 的 `simulate()` 外圈走路徑字元、內圈走全部樣式符號，沒有「只看活著的狀態」。前面的字面預檢是線性的，擋不住「字面都在、但 `*` 走不到」的組合，紅隊用的就是這種。

| 樣式長 m | 路徑長 n | 現有步數 | 步數÷(m·n) | 現有 | 原型 |
|---|---|---|---|---|---|
| 857 | 1,002 | 860,557 | 1.002 | 5.3 ms | 0.06 ms |
| 857 | 2,002 | 1,718,557 | 1.002 | 10.6 ms | 0.03 ms |
| 1,711 | 2,002 | 3,429,105 | 1.001 | 20.6 ms | 0.01 ms |
| 1,711 | 4,002 | 6,853,105 | 1.001 | 50.1 ms | 0.01 ms |

（`bench.mjs`。原型第一列含暖機。）

**哪些語法有線性做法**

| 語法 | 線性？ | 理由 |
|---|---|---|
| 只有 `*` 和字面 | 是 | 每段取最左即可。較早的結尾能走到較晚結尾能走到的所有地方。 |
| `**` 之間是純字面 | 是 | 同上 |
| 兩個 `**` 中間夾「斜線＋`*`」，如 `**/a*/b*/**` | 沒找到 | 一個資料夾配上了，下一個可能配不上，要換起點重來。這等於「含不限定字元的字串搜尋」。 |
| 星號後面有 `?` | 沒找到 | 同一個問題。KMP 靠「相等可以傳遞」，`?` 破壞了它。 |
| `**` 不吃換行 | 會破壞取最左 | `*b**` 對 `b⏎ba`：取最左的 `b` 會錯判不符。原型用每個位置的界線處理。 |

含不限定字元的搜尋，已知一般做法是用 FFT 做到 `O(n log m)`（[Clifford 與 Clifford，講義 PDF](https://ics.uci.edu/~goodrich/teach/cs262P/notes/StringMatchingWithFFT.pdf)、[Bathie 等 2024](https://arxiv.org/abs/2402.07732)，**兩者只見摘要**）。路徑只有 1,000 字元，用 FFT 不划算（推論）。

**前例**

| 來源（讀到原文） | 做法 | 對這裡的意義 |
|---|---|---|
| Go [`path/match.go`](https://raw.githubusercontent.com/golang/go/master/src/path/match.go) | 切成「星號＋一段」，找到第一個相符就 `continue Pattern`，不回頭 | 取最左的正例。它沒有 `**`，所以不必處理中段。 |
| Git [`wildmatch.c`](https://raw.githubusercontent.com/git/git/master/wildmatch.c) | 遞迴，加上 `ABORT_TO_STARSTAR`：`*` 失敗就直接退到上一個 `**` | 印證 `*` 和 `**` 要分兩層。它仍是回溯。 |
| [RE2 README](https://raw.githubusercontent.com/google/re2/main/README.md) | 保證對輸入長度線性，常數隨樣式變大；不支援只能回溯的語法 | 現有比對器就是這一型，問題出在「常數」是 m。 |
| [globset](https://raw.githubusercontent.com/BurntSushi/ripgrep/master/crates/globset/src/lib.rs) | 依字面、副檔名、前綴等分流，剩下的才用 `RegexSet` | 只改善平常情況，不改最壞情況 |
| minimatch 公告 [GHSA-3ppc](https://github.com/advisories/GHSA-3ppc-4f35-3m26)、[GHSA-7r86](https://github.com/advisories/GHSA-7r86-cg39-jmmj) | 多個 `*` 是 `O(4^N)`；多個 `**` 是 `C(n,k)` | 同類事故 |
| minimatch [README](https://raw.githubusercontent.com/isaacs/minimatch/main/README.md) | 超過 `maxGlobstarRecursion` 就當作**不相符**，自稱刻意漏報 | 不能學：看起來確定，其實是錯的 |
| picomatch 公告 [GHSA-c2c7](https://github.com/advisories/GHSA-c2c7-rcm5-vvqj) | 有風險的寫法改寫或當成字面 | 同上 |

- 公告內文讀自 GitHub 官方的 `github/advisory-database` 原始檔。
- Russ Cox 的 [glob 文章](https://research.swtch.com/glob)**只見摘要**：主機被擋，沒有找到官方鏡像。取最左的依據用 Go 原始碼。

## 2. 原型

`S/redesign/glob-linear-proto.mjs`。樣式切成層 `(gap, atom)`，atom 是一段字面或連續 `?`：

```
R(0)   = {start}
R(i+1) = { s+|atom| : atom 出現在 s，且有 r ∈ R(i)，lower[gap][s] <= r <= s }
相符   <=> max R(層數) >= lower[尾 gap][end]
```

- `lower[gap][s]` 是能走到 `s` 的最小起點。每條路徑算一次，所有樣式共用。`**/` 另外要求 `s` 在資料夾開頭。
- 字面用 KMP。下一個 gap 從較早位置走得到較晚位置時，只留較早的。
- 現有的 `simulate`、`findWord` 預檢可以一起刪掉，不是再疊一層。

**差異測試**

| 輸入 | 組數 | 相符 | 差 |
|---|---|---|---|
| 隨機小字母表，3 個種子（`fuzz.mjs`） | 1,200,009 | 523,499 | 0 |
| 長字面、多層（`fuzz2.mjs`） | 200,003 | 137,647 | 0 |
| 窮舉：樣式 ≤6 字、路徑 ≤5 字，含換行（`exh.mjs`） | 7,275,576 | 未計 | 0 |

**反例搜尋的做法**：半數路徑由樣式展開而來，再改一個字元，所以相符率約 44%；四分之一的樣式會用到換行；失敗依長度排序，先看最短的。植入 9 個錯版，每個 10 萬組全部變紅（最少的一個 16 組不同，`mut2.sh`）。

**耗時**

| 資料 | 現有 | 原型 |
|---|---|---|
| 紅隊：12 條 × 200 路徑 | 10,266 ms | 11.6 ms |
| 紅隊：30 條 × 200 路徑 | 25,633 ms | 23.5 ms |
| 一般 30 條 × 20,000 路徑（76.5 萬字元） | 78–92 ms | 39–52 ms |
| 惡意 30 條（段數 ≤16）× 同一批一般路徑 | 142–197 ms | **296–639 ms** |

最後一列原型比較慢：現有的字面預檢在這種資料上先擋掉了。可以接受，但不能說「處處都快」。

## 3. 還需不需要上限

需要。單一規則的成本是

`T <= c × Σ_樣式(層數+1) × Σ_路徑(長度+1)`，c 實測約 5–10 ns，層數 ≤ 2 × 段數 + 1。

前一個因子只由規則決定，後一個只由歷史決定。

| 情況（路徑也是惡意的，20,000 條，**外推**） | 每對 | 全部 |
|---|---|---|
| 寫入上限 30 條、只有 `*`，路徑 1,000 字 | 5.4 µs | 3.3 秒 |
| 寫入上限 30 條、16 顆星全在中段 | 114 µs | 69 秒 |
| 寫入上限 30 條、`a?a?…` 共 480 段 | 4.9 ms | 49 分鐘 |
| 匯入 100 條、只有 `*`，樣式與路徑都 4,096 字 | 161 µs | 5.4 分鐘 |
| 匯入 100 條、`*/` 全在中段，樣式與路徑都 4,096 字 | 35.6 ms | 約 20 小時 |

第三列**今天就能合法寫入**：現有的 16 只數星號，不數 `?`。

**上限**：`段數(樣式) = 星號段 + 連續 ? 段 <= 16`。沿用 `isOverComplexAppliesToGlob` 和同一個 16，只補算 `?`。它只讀規則本身，所以同一條規則永遠得到同一個答案，重建也一樣。

加上上限後，一般 20,000 條路徑上，段數 ≤16 的惡意規則實測：30 條 0.30–0.64 秒，匯入的 100 條 1.0–2.1 秒，都低於 5 秒的等鎖時間。

| 做法 | 好處 | 問題 |
|---|---|---|
| 寫入時拒絕 | 訊息最早 | 蓋不住匯入與更新：文件明寫更新不拒絕、匯入不套用星號規則。要蓋住就得擋掉整份還原檔。 |
| **標成略過（推薦）** | 在 `derive` 判斷，寫入、匯入、舊資料走同一條路；`projection_skips` 已經存在 | 這個專案的讀取會一直帶 `skipped`，直到規則改寫 |
| 分批做完 | 永遠有答案 | 480 段那種要背景跑幾十分鐘，還要多存游標與半成品 |

- 新增時的驗證是既有的輸入檢查，用同一個函式，不是第二個機制。
- 整條規則一起略過，不要只略過那一條樣式，否則沒有旗標會被看成仍有效。
- **這會改掉一個已寫進文件的決定**：`docs/mcp-tools.md` 672 行說 1.8.0 起超限樣式「照常比對」。要由主會話裁決。
- 給使用者的話：「這筆知識的適用路徑有一條用了 {n} 段萬用字元，超過 16 段，所以沒有檢查之後的改動。沒有『可能過時』不代表仍然有效。請拆成較短的樣式。」要指名是哪一筆，不能只在專案層說「有遺漏」。

## 4. 單一交易的上限

| 前例 | 怎麼切 |
|---|---|
| SQLite FTS5（[文件 6.1、6.2、6.8](https://www.sqlite.org/fts5.html)） | `automerge` 到門檻只開始合併，其餘攤到之後的寫入；`'merge', N` 做約 N 頁就停。`crisismerge` 則一次做完。 |
| Differential Dataflow，Materialize 的底層（這層關係是推論；[`spine_fueled.rs`](https://raw.githubusercontent.com/TimelyDataflow/differential-dataflow/master/differential-dataflow/src/trace/implementations/spine_fueled.rs)） | `work(…, fuel)` 每次扣燃料，用完保留半成品，避免大合併造成延遲尖峰 |
| Lucene [`TieredMergePolicy`](https://raw.githubusercontent.com/apache/lucene/main/lucene/core/src/java/org/apache/lucene/index/TieredMergePolicy.java) | 限制單次合併產出的大小，做不完的留給下次挑選 |
| [pg_ivm](https://raw.githubusercontent.com/sraoss/pg_ivm/main/README.md) | 不切；刪到極值就重算受影響的群組，明說可能很久 |

能切的前例，半成品都是不會再變的檔案或批次。這裡的游標走在 `last_changed_at` 上，新寫入會移動它，所以續做還要處理走過的路徑又變新。**為 H1 不值得做。**

**做完第 1 到 3 題後仍有的界線**
- 20,000 條都接近 1,000 字元，而且規則也是惡意的，仍可能鎖住約一分鐘（外推）。規則自己算不出這個因子。
- `finish()` 把一個切片累積的所有規則放在最後一起重找，不受 50 ms 限制，一片最多 500 個單位。紅隊量到 L 級最長 2,545 ms；我沒有拆出其中比對占多少。
- 若日後量到超過等鎖時間，先做小的：累積的 `Σ(層數+1)` 到固定值就結束這一片。它停在規則之間，沿用既有的走訪位置，不必存半成品。

## 5. 複查的指紋（M1）

| 前例 | 綁什麼 |
|---|---|
| Doorstop（[文件](https://raw.githubusercontent.com/doorstop-dev/doorstop/develop/docs/reference/item.md)、[`item.py` 的 `stamp()`](https://raw.githubusercontent.com/doorstop-dev/doorstop/develop/doorstop/core/item.py)） | UID、內文、參照、連結的雜湊，可再加欄位；不同就是未審 |
| [GitHub 受保護分支](https://raw.githubusercontent.com/github/docs/main/content/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches.md) | 核可當時的整份差異；開啟這個選項後，差異一變就失效 |
| Gerrit [`copyCondition`](https://raw.githubusercontent.com/GerritCodeReview/gerrit/master/Documentation/config-labels.txt) | 預設不沿用；只有宣告過的變更種類（如 `NO_CODE_CHANGE`）才沿用舊票 |

共同規則：判決綁審查者所依據的全部輸入，例外要明寫。

```
F(k) = H( 種類, 標題, 內文, 標籤, 參考, 適用路徑, 狀態,
          最後確認(k), 反駁(k),
          依 (完成時間, walk_seq) 排序的 [ (s.id, s.completed_at, 排序後的相符路徑鍵) : s ∈ 之後(k) ] )
之後(k) = 未作廢、列 1–20 檔、不是 k 的來源、完成時間 > 基準、至少一條路徑相符的 Session
```

- 較早的補登、作廢、還原、改時間、改檔案清單都會改變集合，所以都會失效。基準版只放筆數，「作廢一筆、補一筆」會漏；最新一筆更會漏。
- 刻意不放 Session 標題與摘要：它們不改變「之後動了哪些檔」。這是仿 Gerrit 的明寫例外（推論，可再議）。
- 索引未就緒時照現況不收判決。改公式會讓已開著的請求失效一次。
- `laterChanges()` 已一次走訪算出 `all`（`id@時間`），只差相符路徑；開頁時的 `laterSessionsOf` 也已在付這筆成本。

**成本**：一個專案一次走訪，`O(基準後的路徑 + 相符的列 + Σ相符 Session)`。合成資料：20,000 Session、12 萬列、20,000 路徑（`fp.mjs`，記憶體資料庫，未含相符路徑鍵）。

| 規則範圍，基準 | 單筆 | 一次 50 筆 |
|---|---|---|
| 窄，最舊 | 37 ms | 53 ms |
| 一成路徑，最近 5% | 8 ms | 50 ms |
| 一成路徑，最舊 | 75 ms | 1,095 ms |
| 全部路徑，最舊 | 250 ms | 3,680 ms |

最後一格若在寫入交易內算，會占掉大半的等鎖時間。可先在讀取快照算好，進寫入交易後比對既有的 `change_revisions.data_revision`：沒變就用，變了才重算。先量真實資料再決定。

## 四問
1. **根因？** 是。改的是每一步的次數，不是在外面加預算。上限只擋沒有線性做法的語法。
2. **同類找過？**
   - 搜尋 `git grep -nE "compileAppliesTo|appliesToStrength|matchedPaths|\.matches\("`。無預算的有投影 `knowledge-waiting.ts` 237、302、451 行，以及讀取 `knowledge-staleness.ts` 187、306 行；換比對器後一起受益。
   - 有預算的有 `search-repository.ts` 642、1323 行、`file-history-service.ts` 691 行、`knowledge-breadth.ts` 101 行、`knowledge-review-hint.ts` 84 行。它們走同一個比對器，每步的計價要改成每層先扣，並重新量。
   - 搜尋 `minimatch|picomatch|micromatch|globset|matchesGlob` 與 `new RegExp(`：`packages`、`apps` 都是 0 命中，沒有第二套 glob。
3. **公式？** 有，見第 2、3、5 題。邊界：空樣式沿用現有的「永不相符」；單一 `*`、`?`、`**` 由窮舉涵蓋；全部相符走同一條路；極大值見第 3 題。
4. **動測試？** 沒有改任何產品或測試檔。實作時要還原被刪的「15 星」案例，並加上 `?` 段數與中段 `*` 兩例。

## 規則層級
- **數學式**：可達集合、`lower` 界線、段數上限、指紋。
- **已知演算法**：KMP、每段取最左（原型裡是剪枝）。不能再往上，因為要逐字讀路徑。
- **一般程式碼**：樣式切詞。語法本身是逐字定義的。
- 原型的 `walk()` 手數約 26 個分支，超過 15。實作時要拆成「找 atom 出現處」和「判斷可達與剪枝」兩個函式。

## 主張分級

| 主張 | 級別 |
|---|---|
| 現有比對器是 n × m 步 | 實測＋讀碼 |
| 原型與現有差 0（867 萬組） | 實測；不是證明 |
| 只有 `*` 時線性 | 實測＋推論（交換論證） |
| 中段斜線加 `*`、`?` 沒有簡單線性做法 | 推論；FFT 部分只見摘要 |
| 一般歷史下惡意規則 ≤ 2.1 秒 | 實測，段數 ≤16 且真的走進比對的只有 3 種形狀，不是上界 |
| 惡意歷史的秒數 | 外推 |
| 480 個 `?` 段今天可合法寫入 | 實測：965 字元的樣式，`isOverComplexAppliesToGlob` 回 false；沒有實際呼叫寫入 |
| 前例的做法 | 前例，讀到原文；另標者除外 |
| 指紋成本 | 合成模擬，不是產品量測 |

## 反例嘗試
- 找原型的錯：隨機、長字面、窮舉都沒有。窮舉的樣式不含第二個字母，長度也有限。
- 找原型變慢的輸入：成功三種，`?` 很多、中段 `*`、一般路徑上的惡意規則。因此推薦仍留上限。
- 找「只由規則算」的上限能否保證 5 秒：不能，歷史因子不在規則裡。
- 位元平行（一次處理 32 個符號）沒有實作：只把 m 除以 32，4,096 字的樣式仍要 128 個字組，而且多一套狀態。

## 前例搜尋紀錄
- 查詢：Russ Cox "Glob Matching Can Be Simple And Fast Too" linear time greedy star leftmost｜領域：字串比對
- 查詢：pattern matching with don't cares wildcards O(n log m) Clifford｜領域：演算法理論
- 直接讀：Go path.Match、RE2、Git wildmatch 與 gitignore、globset｜領域：語言函式庫、版本控制、搜尋工具
- 直接讀：minimatch 與 picomatch 的說明、更新紀錄、公告｜領域：資安
- 直接讀：FTS5、Lucene、Differential Dataflow、pg_ivm｜領域：資料庫、串流計算
- 直接讀：Doorstop、GitHub 受保護分支、Gerrit｜領域：需求管理、程式碼審查

## 與前例的差異
- 與 Go 不同：這裡有 `**`，中段可能重來，所以記住整層的可達位置，不只記一個。
- 與 Git 不同：不遞迴、不回溯。`a**/` 這類黏著的 `**` 兩邊都當成 `*`，語意相近，但我沒有逐例比對。
- 與 minimatch、picomatch 不同：超限時說「沒有檢查」，不回「不相符」，也不改變樣式意思。
- 與 FTS5、Differential Dataflow 不同：不切單一規則，理由見第 4 題。

