# 顧問報告：路徑相等只有一個式子、收尾提醒讀頁面狀態（第三階段，#659）

設計結論：H 0 M 1 L 5（對主會話裁定 ruling-p3-answers.md 的意見；受審 `d1295310611a`，唯讀，沒有建置、沒有跑產品測試）

紅隊兩個中等問題的處置：

- **紅隊 M1（同一路徑兩種 Unicode 寫法，各讀者答案不同）：收，方向同意，式子要換。** 根因不是「少一次 NFC」，是「算路徑鍵的函式有兩個，整理步驟不同」。Unicode 只是其中一步；雙斜線、重複的 `./`、壞掉的代理字元也是同一類（實測，見反例 1）。一個式子應該是 core 已有的 `pathKey(pathExact(p))`，`normalizePath` 把它當內層，自己只留「去行號」和「切專案前綴」。裁定寫的 `lower(NFC(p))` 少了最後一次 NFC 和 `pathExact` 的步驟，照那一句實作會留下同類。這是本報告唯一的 M。
- **紅隊 M2（收尾提醒漏兩種原因）：收，改讀頁面狀態，值得付。** 但不要直接讀 `knowledge_page_counts.waiting`，改成呼叫開工脈絡用的同一個讀者：提醒 ⟺ `KnowledgePageList.waiting(projectId, 1)` 有回任何一頁。提醒文字本來就叫 Agent 去看那份清單，所以「提醒」與「清單非空」是同一句話，落後、重建中的處理也沿用清單既有的，不必再寫一份。`somePageWaits` 的 SQL 和只有它在用的索引一起刪。

主會話其餘六項（3–8）沒有要推翻的，補充兩點在「五、其餘六項」。

---

## 一、路徑鍵

### 1.1 現在有幾份、差在哪（讀碼）

| 步驟 | `pathKey∘pathExact`（core，式子 A） | `normalizePath`（storage，式子 B） | `file-history-paths.ts` 的切前綴 |
|---|---|---|---|
| 去頭尾空白 | 不做 | 做 | 做（另留一份不去的） |
| `\` 換 `/` | 做 | 做 | 做 |
| 連續斜線併一個 | 做 | **不做** | 做（經 pathExact） |
| 開頭 `./` | 重複去 | **只去一次** | 重複去 |
| 壞的代理字元換 U+FFFD、含 NUL 就不是路徑 | 做 | **不做** | 做 |
| 行號 `:12`、`#L7` | 不做 | 做（`#L` 之後全切） | 做（另一條正規式，`#L` 只切到該段結尾） |
| 切根目錄、專案名稱 | 不做 | 做，在「只轉小寫」的形式上比、照小寫後的長度切 | 做，`afterPrefix`：照前綴原本的長度切原字串 |
| NFC → 小寫 → NFC | 做 | **只有小寫** | 做（切完之後） |

粗體四格就是讀者答案不一致的來源，NFC 只占一格。

### 1.2 建議的式子

```
E(p)  = pathExact(p)                       // 已存在
K(e)  = NFC(lower(NFC(e)))                 // 已存在，pathKey
去行號(e) = 既有的 stripLineAnchor 加結尾的 :行[:欄]
B(raw, 專案們) = 切( K( 去尾斜線( 去行號( E( trim(raw) ) ) ) ),  K(E(根目錄)),  K(E(專案名稱)) )
切(k, r) = k 等於 r 時回空字串；k 以 r + "/" 開頭時回 k 去掉 r 與那個斜線；否則不切
```

`normalizePath(raw, projects)` 直接回 B。順序是「先 E、再去行號、再 K、最後切」，理由：

- **先 E 再去行號**：`projector/knowledge-waiting.ts` 現在就是對 `session_paths.path_key`（已經過 E 與 K）再呼叫 `normalizePath`。先 E 才能讓「對原字串算」與「對已存的鍵再算」得到同一個值（實測：30 萬筆隨機字串 `B(A(p)) ≠ B(p)` 只有 2 筆，都是結尾為「空白與斜線交錯」的字串，見反例 3）。
- **在鍵上切前綴**：兩邊都已經是同一種形式，比對就是一般字串的相等與開頭比較，切的長度是「鍵形式的前綴長度」，切的對象也是鍵，所以「長度變了怎麼辦」這個問題不存在。現在的做法是在小寫形式上比、或拿前綴原長去切原字串，兩種形式長度不同（`İ` 小寫後是兩個字元，NFD 的 `é` 比 NFC 多一個）才會出錯。
- **可以在鍵上切的條件**：K 對斜線分段是同態，也就是 `K(a + "/" + b) = K(a) + "/" + K(b)`。小寫規則裡唯一看前後文的是希臘文結尾 sigma，而 `/` 不是字母也不是「可忽略」字元，會擋住前後文；NFC 不會跨過 `/` 合成，也不會產生或吃掉 `/`。實測：全部 1,112,063 個碼位放在 `/` 前後，斜線數都不變；286,963 筆隨機路徑「絕對寫法切根」等於「相對寫法直接算鍵」，0 筆不同。

### 1.3 逐點回答

- **要直接回 B(A(p), A(專案)) 嗎？** 要。`knowledge-waiting.ts` 的 `comparable`、`comparedContext`、`comparableFile` 三個包裝因此變成多餘，刪掉，呼叫點（`knowledge-staleness.ts`、`knowledge-review-hint.ts`、`knowledge-breadth.ts`、`knowledge-waiting.ts` 本身）直接呼叫 `normalizePath(文字, [專案])`。`hotspot-repository.ts:484` 的 `pathExact(normalizePath(...))` 再 `pathKey` 也縮成一次呼叫。`applies-to-keys.ts` 的 `termOf` 每段再做一次 NFC、`appliesToLookupKeys` 自己對根目錄 `replace + toLowerCase`，都改用同一個函式：前者變成沒有作用要刪，後者改呼叫 K∘E。
- **大寫轉小寫後不是 NFC 的字怎麼算？** 照 K 的定義算，不另外補規則。K 最後那次 NFC 就是為這件事存在。實測結果：
  - 單一碼位：1,112,063 個裡，「NFC 後轉小寫」不是 NFC 的有 0 個；K 套兩次與套一次不同的有 0 個。多個字元連在一起時才會出現，隨機 30 萬筆 K 都冪等。
  - `İ`（U+0130）小寫是 `i` 加上方一點，兩個字元；根目錄含 `İ` 時，大寫與小寫寫法在新式子下都切得掉。
  - **K 不合併的寫法（定義如此，寫進 `pathKey` 的註解）**：`STRASSE.md` 與 `straße.md` 不同鍵；`İ.md` 與 `i.md`、`I.md` 與 `ı.md` 不同鍵；`ΟΔΟΣ.md` 的鍵是 `οδοσ.md`，和 `οδος.md` 不同鍵（後面接副檔名時 Σ 不算結尾），但沒有副檔名的 `ΟΔΟΣ` 與 `οδος` 同鍵。全形 `Ａ.md` 與 `a.md`、連字 `ﬁle.md` 與 `file.md` 不同鍵，這是對的，不要換成 NFKC：那會把檔案系統上不同的兩個檔併成一個。
  - 不建議為 sigma、ß 加「大小寫摺疊」步驟：JavaScript 沒有內建，要自己帶對照表；會發生在「同一個希臘文或德文檔名，一次全大寫一次小寫」這種手打差異上，機率很低。若主會話要做，現在做最便宜（投影反正要升版），但我不建議開這條線。
- **顯示用的原樣寫法從哪裡來？** 不從鍵來。鍵函式只回鍵。原樣寫法三個既有來源都不動：`session_paths.path_exact`（檔案歷史的 spellings）、`file-history-paths.ts` 的 `shown`（`pathExact` 的結果）、規則自己存的 `appliesTo` 原文。
  - `file-history-paths.ts` 需要「切掉前綴後的原樣寫法」，不能在鍵上切。做法：先用鍵判斷「這個寫法在不在這個根底下」，成立時從 E 形式照**段數**切（根有 m 段就去掉前 m 段），不照字元數切。這樣 `afterPrefix` 在這個檔案的兩個用途都能刪，「根目錄含重音時切不掉」（盤點表第 3 列）一起修好。
- **純 ASCII 快速路徑值不值得？** 不值得，先不加。實測（Node 26.15.1，60 字元的 ASCII 路徑，100 萬次）：只轉小寫 30–33 ns；NFC·小寫·NFC 190–305 ns；加 ASCII 判斷的版本 65–104 ns。每條路徑省 0.13–0.2 微秒，全部重建 20 萬條路徑才省約 30 毫秒。之後真的在剖析裡看到，再加在 `pathKey` **裡面**一處，不要在外面多一條路。要留的是根目錄鍵的小快取（現在的 `loweredRoots`，改存 K∘E 的結果）：實測不快取時每條 1.6–1.8 微秒，比舊的 0.55–0.66 微秒慢三倍，主要是每次重算根目錄的鍵。
- **哪些衍生表存了 B 的結果，要一起升版？**

| 衍生表 | 所屬投影 | 存了什麼 | 新式子下會不會變 | 處置 |
|---|---|---|---|---|
| `search_paths` | `search`（現在 2） | `normalizePath(工作的檔案)`、規則引用的路徑 | 會（非 NFC、雙斜線、重複 `./`） | 升 3 |
| `knowledge_applies` | `session_paths`（現在 4） | `normalizePath(appliesTo)` 各段的雜湊 | 會 | 升 5 |
| `knowledge_waiting` | `session_paths` | `patterns_json`、`project_name`、`root_path`（`comparable` 形式） | 只有雙斜線、重複 `./`、壞字元的項目會變 | 同上那次升版涵蓋 |
| `session_paths`、`path_stats`、`graph_files` | `session_paths` | A 的結果 | 不變 | 跟著同一個投影重建一次，內容相同 |

  兩個投影在 `origin/main` 都還不存在（`git show origin/main:packages/storage/src/projector/session-paths.ts` 沒有這個檔），所以升版沒有使用者代價（讀碼）。檔案歷史的續讀憑證存的是 A 的鍵，不受影響。

### 1.4 一個會被新式子打破的地方（要一起改）

`knowledge-mentions.ts:98–101`：文字裡的詞先 `normalizePath`，再用結果裡有沒有 `://` 判斷是不是網址，是的話才收「斜線之後的每一段」。E 會把連續斜線併成一個，`https://example.com/src/a.ts` 變成 `https:/example.com/src/a.ts`，判斷就失效，網址結尾的 `src/a.ts` 不再對得上（實測，見反例 2）。改成用**原本的詞**判斷是不是網址。

## 二、知識規則與文字裡提到的檔名，用同一個鍵會不會多對上

不會多出「不該對上」的；有一處會少對上（上面 1.4），要修。

- **NFC**：只合併 Unicode 定義為同一段文字的寫法。`café.md` 的兩種寫法本來就該對上。全形、連字、上標這些不合併（沒用 NFKC）。
- **萬用字元樣式**：樣式與路徑都過 K 之後，`caf?.md` 對得上兩種寫法的 `café.md`（以前 NFD 寫法是兩個字元，對不上）。`e*` 不再對上 NFD 的 `é…`：以前把 `é` 拆成 `e` 加重音符號所以對得上，那是錯的，現在一致。
- **只提檔名**（`byName`：同名檔只有一個時才算）：以前同一個檔的兩種寫法會被算成「同名兩個」而不算，現在算一個，結果更準。
- **併斜線、去重複 `./`**：只會讓 `src//a.ts` 與 `src/a.ts` 對上，是同一個檔。
- **壞的代理字元都換成 U+FFFD**：兩個不同的壞字串可能同鍵。只發生在本來就壞掉的輸入，不處理。
- `chargeNormalizePath` 的額度式子是照 `normalizePath` 的成本訂的，新式子仍是線性，常數變大約三倍；額度單位要不要跟著調由實作者量（推論）。

## 三、收尾提醒

### 3.1 步數式子（從 `projector/knowledge-page-state.ts` 與遷移 85 的變更對照表推）

記號：R = 專案的可讀工作數，P = 專案的頁數，c = 引用某筆工作的頁數，Δ = 這次跨過門檻的頁數，j(p) = 第 p 頁要重新判斷的工作數（收到時間晚於該頁上次審查的那些）。

| 事件 | 排進佇列的項目 | 碰到幾頁 | 步數 |
|---|---|---|---|
| 一筆新工作（在所有頁的位置之後） | `page_project` 一筆 | Δ（平常是 0；每頁每次存檔之間最多進一次） | R（`countReadable` 數索引）＋ Δ ＋ 常數 |
| 遲到的工作（完成時間不晚於某頁的位置） | `page_project`、`page_inputs` | **P（整個專案每一頁）** | R（整個專案讀一次，各頁共用）＋ Σ_p (log R + j(p) + 該頁引用數) ＋ 被判斷工作的檔案清單 |
| 改到被引用的工作 | `page_source`；改到的欄位在對照表的七欄內且已被某頁越過時，再加 `page_inputs` | c，或 P | c 頁各自重算；或同上一列 |
| 作廢 | `page_project`；已被越過加 `page_inputs`；被引用加 `page_source` | 0、c 或 P | R，或同遲到那一列 |

最壞情況跟 **P × (log R + j) + R** 成長，發生在遲到、作廢或改到已被越過的工作。新工作只跟 R 成長，跟頁數無關。

實測（記憶體資料庫，自造資料，`exp3.mjs`）：

| R | 數可讀工作 | 翻一格範圍（1,000 頁裡 143 頁進等待） | 讀計數 | 整個專案讀進記憶體一次 |
|---|---|---|---|---|
| 1,000 | 0.05 ms | 0.05 ms | 0.001 ms | 0.5–0.7 ms |
| 20,000 | 0.5–0.6 ms | 0.04 ms | 0.001 ms | 9–12 ms |
| 100,000 | 2.7–3.0 ms | 0.04 ms | 0.001 ms | 46–57 ms |

### 3.2 值得付嗎

值得，理由三個：

1. **最常見的情況便宜**：一筆新工作是 R 筆索引項加常數，兩萬筆工作時約 0.5 毫秒。
2. **昂貴的情況有上限，而且本來就有人要付**：`catchUpForRead` 一次最多 50 毫秒、不等寫入鎖、可續做。收尾不付，下一次開工脈絡或背景整理也要付同一筆。
3. **收尾已經在付同一類的錢**：同一段程式裡 `findKnowledgeToReview` 先呼叫 `catchUpStaleness`，也就是對 `session_paths` 做一樣的有限追平（`knowledge-review-hint.ts:143`）。不是新開一類成本。

主會話的條件「存一筆的步數與頁數無關」：新工作成立；遲到與作廢不成立，但有 50 毫秒上限。我建議把條件改寫成「新工作的步數與頁數無關；其他情況收尾最多多花一個整理片段」。

### 3.3 讀什麼

建議：`提醒 ⟺ knowledgePageList.waiting(projectId, 1).items.length > 0`。

- 與裁定的差別：裁定寫「讀 `knowledge_page_counts.waiting > 0`」。狀態完整時兩者相等（計數 = 等待表的列數，紅隊實測成立）。狀態落後或重建中時，計數不能信，直接讀它就要自己再訂一套「落後時怎麼答」，那又是第二份規則。`waiting()` 已經有：讀得到就列等待表，重建中只列有更新請求的頁，並且自己先追平一次。
- 追平做不完（遲到的工作、頁很多）時，這一次的提醒可能沒有，下一次開工脈絡會列出來。這和開工脈絡在同一瞬間的答案一致，所以兩個讀者不會互相矛盾。
- 文字 `PAGE_WAITS_HINT` 不用改：它說的就是「去看那份清單」，現在意思和行為完全一樣，不需要另做 Agent 理解測試（裁定 ruling-page-state 第 8 點要的那次仍照做）。

### 3.4 另外三個選項為什麼不選

- **讀還沒追平的計數**：這筆工作自己排進去的 `page_project` 還沒套用，剛好漏掉「這是第三筆」這個最該提醒的時刻。
- **把兩種原因加進事實 SQL**：「來源要核對」要解析每頁的段落與標記，「三筆遲到」要讀工作的檔案清單逐頁判斷，寫成 SQL 等於把投影的推導再寫一次，還要走訪每一頁。
- **維持只提醒兩種並寫明**：最簡單，但留下兩份「頁在不在等」的規則，紅隊 M2 就是這樣來的。只有在主會話不接受「收尾多花最多一個片段」時才退到這個。

### 3.5 一起刪的東西

- `knowledge-page-reminder.ts` 的 `PAGE_WAITS_SQL` 整段；檔案剩提示文字和一行判斷。
- `idx_knowledge_pages_position`：盤點說只有收尾提醒在用。遷移 85 還沒發行，從遷移 85 和 `database-schema.ts` 拿掉，不另開一個刪索引的遷移。**要主會話先確認沒有要保留的資料庫副本已經升到 85**（未查）。
- `idx_knowledge_pages_update_requested` 另有兩個讀者，留著。

## 四、「重送不寫入任何一列」這條測試

只比事實表：方向對，但說得不夠準，也比原本鬆。只比事實表會放過「每次重送都重寫一次衍生表」這種退步。

更準的說法是兩句，都要驗：

1. **重送不動任何事實**：資料版次不變（`currentDataRevision`，每一筆事實寫入都會讓它前進），事實表指紋相同（`factsOf`，`finalize-retry-contract.ts` 已有，疊到新底座後可用；第三階段疊合的工作樹 裡還沒有這個檔）。
2. **衍生表最多被追平一次**：同一個請求送第三次，`total_changes()` 和第二次之後相同。原本「完全不寫」的強度留在這一句。

為什麼第二次會寫（推論，沒有跑）：測試讓第一次的查詢丟例外，例外發生在追平之前，所以第一次沒有追平；第二次查詢成功，補上的就是這筆工作自己排進佇列的那幾項。紅隊看到的 320 對 314，多出的 6 次寫入我推論是這個，實作者要用逐表比對確認多出的列都在衍生表與佇列。正常情況（第一次查詢沒失敗）第二次連衍生表都不會寫。

這不算為了過關改測試：期望值從「一個總數相等」換成「資料版次相等＋事實指紋相等＋第三次總數相等」，三條都比原本具體，並且分清楚哪一類寫入是允許的。註解裡「a duplicate, which writes nothing」改成「不寫任何事實；衍生資料最多追平一次」。

## 五、其餘六項

- **第 5 項（清單跨兩個時刻）**：不要新包一層。`knowledge-staleness.ts` 的 `readStaleness` 已經是「先追平一次，再在一個讀取交易裡讀狀態與列」，`searchKnowledge` 改走它。
- **第 8 項（測試缺口）**：除了紅隊列的兩個情境，把路徑寫法也加進既有隨機歷史的產生器：同一個檔的 NFC 與 NFD、大小寫、雙斜線、`./`、絕對寫法、專案名稱開頭的寫法，檔名和專案名稱、根目錄都要。這樣紅隊 M1 這一類由「各讀者一致」那條既有性質守住，不靠單獨一個 `nfc.test.ts`。
- 第 3、4、6、7 項沒有意見。第 3 項提醒一點：收尾新增的追平走 `catchUpForRead`，它本來就不等寫入鎖，不會多出一個 10 秒。

---

## 規則層級

| 規則 | 層級 | 為什麼不能再往上 |
|---|---|---|
| 路徑相等：`B(p) = B(q)`，`B = 切 ∘ K ∘ 去行號 ∘ E` | 數學式 | 已是最高 |
| 切前綴：鍵等於前綴，或以「前綴 + /」開頭 | 數學式（靠 K 對 `/` 分段同態） | 已是最高 |
| 原樣寫法切前綴：去掉前 m 段 | 數學式（段數，不是字元數） | 已是最高 |
| 頁在等：有請求 ∨ 來源要核對 ∨ seen ≤ R − 3 | 數學式（既有） | 已是最高 |
| 收尾提醒 = 開工脈絡的等待清單非空 | 數學式（同一個讀者的同一個值） | 已是最高 |
| R 變動只翻 `seen` 索引上一段範圍 | 已知演算法：索引範圍掃描，成本 O(log P + Δ) | 要找出哪些頁跨過門檻，單一式子給不出列 |
| 追平有上限、可續做 | 已知機制：有時間預算的增量檢視維護 | 成本來自資料量，不是算式 |
| 去行號（`#L7`、`:12:3`） | 一般程式 | 是「工具會在路徑後面加什麼」的經驗規則，沒有不變式可推 |
| 重送：資料版次不變、第三次總寫入數不變 | 數學式（兩個等式） | 已是最高 |

## 四問

1. **是不是從根因處理？**
   - 路徑：是。根因是「算鍵的函式有兩份（加檔案歷史的切前綴共三份）」，處置是只留一份，另外兩處改成呼叫它。只在 `normalizePath` 補一行 NFC 不是根因處理，會留下雙斜線等同類。
   - 提醒：是。根因是「頁在不在等」寫了兩份，處置是刪掉一份，讀開工脈絡用的那一份。
2. **同類的地方有沒有一起找過？** 有，指令與命中：
   - `grep -rn "normalizePath(\|pathKey(\|pathExact(\|afterPrefix(\|loweredRoot(" --include=*.ts packages/*/src apps/*/src`（在 第三階段疊合的工作樹）。命中與處置：
     - `search-documents.ts:384`、`search-repository.ts:598、766`、`related-pending.ts:112`、`related-work-service.ts:67`、`file-history-service.ts:279`、`knowledge-mentions.ts:98`、`applies-to-keys.ts:42`：都呼叫 `normalizePath`，函式改了就一起對。
     - `knowledge-waiting.ts:107、112、117`：三個包裝刪掉。`hotspot-repository.ts:484`：外面兩層刪掉。
     - `applies-to-keys.ts:20、55`：自己的 NFC 與自己的根目錄小寫，改用同一個函式。
     - `file-history-paths.ts:25、33`：`afterPrefix` 改成「用鍵判斷、照段數切」。
     - `handoff-parser.ts:597`：寫入端整理寫法用的 `afterPrefix`，切不掉只是存下比較長的寫法，讀取端的鍵會再切一次，不改。
     - `session-paths.ts`、`hotspot-repository.ts:251`、`graph-files.ts`：已經是 A 或刻意逐字，不改。
     - `packages/shared/src/agent-usage/*` 的 `normalizePath`、`desktop-core` 的 `pathKey`：同名不同物，是作業系統實體路徑，不改。
   - `grep -rn "somePageWaits\|PAGE_WAITS_HINT" --include=*.ts packages apps`：只有 `store.ts:393、3383` 一個呼叫點。
   - `grep -rn "catchUpForRead(" --include=*.ts packages`：9 處讀者都是「先追平再讀」，收尾提醒是唯一不經追平、直接讀事實的知識頁讀者。
   - `grep -n "idx_knowledge_pages_position" -r packages/storage/src`：定義兩處、讀者只有收尾提醒。
   - 行號的兩種切法（`search-text.ts` 的 `stripLineAnchor` 與 `file-history-paths.ts` 的 `LINE_SUFFIX`）不同，是同一類的第三份。這一輪不併：兩邊對「檔名真的叫 `a:12`」的處理策略不同（一個只取一種解讀，一個列出最多五種依序試），併起來要先決定策略，建議開後續卡。
3. **能不能改成用資料不變式算出來的公式？** 能，見「規則層級」。邊界：
   - 空：空字串、只有空白、只有 `./`、含 NUL，`E` 回「不是路徑」，B 回空字串，呼叫點現有的 `.filter(Boolean)` 照舊濾掉。
   - 單一：路徑就是根目錄本身，切完是空字串（現在的行為相同）；路徑就是專案名稱本身而後面沒有斜線，不切（現在的行為相同）。
   - 全部：根目錄是 `/` 時 `E` 回「不是路徑」，等於沒有根，不切；不會把每條絕對路徑都切掉開頭。
   - 極大：全部步驟線性；1,000 字元上限 `MAX_CHANGED_PATH_LENGTH` 不變。
   - 提醒的邊界：沒有頁（清單空，不提醒）；一頁在等；全部頁在等（讀一列就停）；頁極多且遲到（追平做不完，照落後回答）。
4. **有沒有為了過關而去動測試？** 這一輪沒有改任何檔案。建議實作者改的期望值只有一處：`finalize-reminders-replay.test.ts` 的 `expect(changes()).toBe(before)`，換成第四節的三個等式，理由寫在那一節。

**整潔關卡（預估，實作者以實際為準）**

| 函式 | 分支 前→後 | 行數 前→後 |
|---|---|---|
| `normalizePath` | 12 → 約 6 | 22 → 約 12 |
| `loweredRoot`（改名、改存鍵） | 3 → 3 | 9 → 9 |
| `comparable`、`comparedContext`、`comparableFile` | 1、1、2 → 刪除 | 3、3、4 → 0 |
| `termOf` | 1 → 1 | 1 → 1（少一次 NFC） |
| `relativeToRoot`、`withoutProjectName` | 4、3 → 各約 3 | 9、7 → 相近 |
| `somePageWaits` | 1 → 1 | 3 → 1（SQL 常數 22 行刪除） |
| `finalizeSession` | 不變 | 不變（呼叫點多傳一個參數） |
| `mentionSetOf` | 不變 | 不變（判斷網址改看原詞） |

## 主張分級

| 主張 | 分級 |
|---|---|
| `normalizePath` 與 `pathKey∘pathExact` 在連續斜線、重複 `./`、NFC 三處結果不同 | ［實測］`exp2.mjs` 具名案例 |
| K 冪等；單一碼位「NFC 後小寫」都已是 NFC | ［實測］全碼位 1,112,063 個、隨機 20 萬筆 |
| K 不改變斜線數；在鍵上切前綴 = 相對寫法的鍵 | ［實測］全碼位四種位置 0 筆；隨機 286,963 筆 0 筆 |
| `B(A(p)) = B(p)` | ［實測］30 萬筆裡 2 筆不成立，都是結尾為空白與斜線交錯 |
| 根目錄含 `İ`、NFD 根目錄、NFD 專案名稱前綴，新式子都切得掉 | ［實測］ |
| `ß`／`SS`、`İ`／`i`、帶副檔名的結尾 sigma 不同鍵 | ［實測］ |
| 網址過 E 之後不再含 `://` | ［實測］ |
| ASCII 快速路徑每條省 0.13–0.2 微秒 | ［實測］單機、暖機後兩輪，數字會隨機器變 |
| 新工作只排 `page_project`；遲到的工作讓整個專案每頁重算 | ［讀碼］`schema-migrations.ts:229–252`、`knowledge-page-state.ts` |
| 數可讀工作 2 萬筆約 0.5 毫秒 | ［實測］記憶體資料庫、自造資料；真實檔案資料庫與冷快取沒量 |
| 收尾已經對 `session_paths` 做同樣的有限追平 | ［讀碼］`knowledge-review-hint.ts:143`、`store.ts` 收尾提醒段 |
| 兩個投影還沒發行 | ［讀碼］`origin/main` 沒有 `projector/session-paths.ts`、`projector/search.ts` |
| 改讀清單後四種情況都有提示 | ［推論］紅隊試過「讀 page_state」成立；我建議的「讀 `waiting()`」沒有跑 |
| 第二次重送多出的寫入都在衍生表與佇列 | ［推論］待實作者驗證 |
| `chargeNormalizePath` 的額度要不要調 | ［推論］待實作者驗證 |
| APFS 存原樣、用正規化後的雜湊比對 | ［前例］讀了 Apple 原文 |
| git 在 Linux 把 NFC 與 NFD 檔名當兩個路徑 | ［實測］git 2.43.0 |
| git 在 macOS 用 `core.precomposeUnicode` 在邊界轉成 NFC | ［推論］憑記憶，原文被網路擋住 |

待實作者驗證：上表三個［推論］，加上「刪 `idx_knowledge_pages_position` 後查詢計畫關卡沒有別的讀者點名它」。

## 反例嘗試

重跑方式：`nodes/node-v26.15.1-linux-x64/bin/node （暫存）/exp1.mjs`（另有 `exp2.mjs`、`exp3.mjs`，同一個資料夾；`key.mjs` 是把 `path-key.ts` 與 `search-text.ts` 的純函式照抄成 JavaScript）。

1. **只補 NFC 夠不夠？** 不夠。`docs//café.md`：舊 `"docs//café.md"`，新 `"docs/café.md"`。`././docs/café.md`：舊 `"./docs/café.md"`，新 `"docs/café.md"`。`session_paths` 的鍵是後者，所以只補 NFC 之後，這兩種寫法在規則清單與檔案歷史之間仍然不一致。
2. **把 E 放進 `normalizePath` 會不會打壞別的？** 會打壞一處：`https://example.com/src/a.ts` 經過新式子是 `https:/example.com/src/a.ts`，`includes("://")` 從 true 變 false，`knowledge-mentions.ts` 就不再收網址結尾的路徑。處置見 1.4。
3. **對已存的鍵再算一次會不會變？** 30 萬筆隨機字串 2 筆不同，例：結尾是 `:12/ /` 的字串，原字串先去掉最後一個斜線再去空白，鍵則相反。真實路徑不會以「斜線、空白、斜線」結尾，不補；性質測試的產生器排除這個形狀並寫明。
4. **在鍵上切前綴，長度會不會錯？** 根目錄 `/srv/İstanbul`，路徑寫成 `i̇stanbul`（兩個字元）或 `İSTANBUL`：新舊都回 `a.ts`。NFD 寫的根目錄 `/Users/Zoë/Café-Tool/...`：舊的切不掉，回整條絕對路徑；新的回 `docs/café.md`。NFD 寫的專案名稱前綴：舊的切不掉，新的切掉。
5. **結尾 sigma 會不會讓「切完的鍵」和「相對寫法的鍵」不同？** 字母表裡放了 Σ、σ、ς 與 `.`，286,963 筆 0 筆不同：`/` 擋住了前後文。
6. **收尾讀清單，頁很多又遲到時會不會拖住收尾？** 不會超過一個片段：`catchUpForRead` 以 50 毫秒為限、遇鎖就放棄。代價是那一次可能沒有提醒。這一條是讀碼，沒有跑。
7. **讀沒追平的計數行不行？** 不行：這筆工作自己的 `page_project` 還在佇列裡，R 還是舊值，「第三筆」那一次不會提醒。讀碼推得，沒有跑。

## 前例搜尋紀錄

- 查詢：APFS filename normalization-insensitive preserves normalization hash｜領域：檔案系統（Apple 官方文件，讀到原文）
- 查詢：git config core.precomposeUnicode core.ignoreCase｜領域：版本控制（官方文件 git-scm.com 被網路擋住；本機沒有 man 頁；改用本機 git 2.43.0 實測）
- 查詢：refresh=wait_for 寫入後等索引更新再回答｜領域：搜尋引擎（www.elastic.co 被網路擋住，沒讀到）
- 查詢：view query update=true/false/lazy、stale=ok｜領域：文件資料庫（docs.couchdb.org 被網路擋住，沒讀到）
- 查詢：`invalidateQueries` 在變更之後要不要等重新讀取｜領域：前端資料快取（讀了本機 `node_modules/@pinia/colada` 2.0.3 的 `dist/index.d.mts` 原始宣告）
- 查詢：同一段程式裡已有的「寫入後先追平再回答」｜領域：本產品自己的程式（`knowledge-review-hint.ts:143`）

讀到原始來源的：APFS、Pinia Colada 兩個，跨檔案系統與前端快取兩個領域；git 是實測行為。另外三個網站連不上，這個環境的網路設定沒有放行 git-scm.com、www.elastic.co、docs.couchdb.org，GitHub 上其他儲存庫也沒有開放。

## 與前例的差異

- **APFS**（原文：保留檔名在磁碟上的大小寫與正規化寫法；用正規化後的雜湊提供不分正規化寫法的比對；兩種變體都不分正規化；依 Unicode 9.0）。相同：存原樣、比對用鍵，鍵依賴 Unicode 版本。不同：
  - APFS 的不分大小寫是大小寫摺疊，本案是 `toLowerCase`，所以 `ß`、結尾 sigma 的結果不同。本案不追求和某個檔案系統一模一樣：使用者的檔案可能來自三種作業系統，沒有唯一正解，只要求「同一個資料庫裡每個讀者用同一個式子」。
  - APFS 固定一個 Unicode 版本；本案跟著執行的 Node.js。`pathKey` 的註解已經寫明換版本會改鍵，那時靠投影升版重建。
  - APFS 比的是單一檔名；本案的鍵還要去掉行號、根目錄、專案名稱，這些是「引用怎麼寫」的問題，檔案系統沒有，所以拆成外層。
- **git**（實測：Linux 上 NFC 與 NFD 的 `café.md` 是兩個索引項；設 `core.ignorecase=true` 也不會用另一種大小寫找到檔案）。git 預設以位元組為準，把「是不是同一個」交給檔案系統。不照搬：本案讀的是 Agent 手打或工具回報的路徑，沒有檔案系統可以問，所以要自己有鍵。
- **Pinia Colada**（原始宣告：`invalidateQueries(filters, refetchActive)` 回傳 Promise；範例在 `onSuccess` 裡呼叫）。相同：寫入後把衍生資料標成過期，由呼叫端決定要不要等重新讀取完成。不同：
  - 它重新讀取的成本是一次網路請求，沒有上限；本案的追平有 50 毫秒上限且可續做，所以「等」不會拖住寫入的回答。
  - 它只重讀正在被使用的查詢；本案只追平這個讀者要的那一個投影，精神相同。
  - 它沒有「追不上時怎麼答」；本案有（落後時照清單既有的答法），這是從「兩個讀者同一瞬間不能矛盾」推出來的，不是前例給的。

## 參考資料對照

| 參考 | 對到本題哪一點 | 哪裡不同 |
|---|---|---|
| APFS：保留原樣、雜湊比對 | 1.3「顯示用的寫法不從鍵來」；鍵函式只回鍵 | 摺疊規則不同；Unicode 版本固定與否不同 |
| APFS：依特定 Unicode 版本 | 1.3 升版表；鍵依賴 Node 的 Unicode 資料 | 本案靠投影版本重建 |
| git 2.43.0 實測 | 1.1 為什麼不能把相等交給別人 | git 有檔案系統可問，本案沒有 |
| Pinia Colada `invalidateQueries` 回傳 Promise | 3.2「寫入後先追平再答」是可選且常見的做法 | 本案的等待有上限 |
| 本產品 `catchUpStaleness` 在收尾裡 | 3.2 第 3 點：收尾已付同類成本 | 無 |
| research-dispatch-3.md 的「讀的過程固定同一個時間點」 | 五、第 5 項：清單用一個讀取交易 | 那是跨頁續讀，這裡是單次讀取內 |
| 紅隊報告的 `dbsp`、`amcheck` | 五、第 8 項：路徑寫法放進隨機歷史，由「讀者一致」守住 | 無 |

## 未查

- 沒有建置、沒有跑任何產品測試；所有「改完後會怎樣」都是讀碼或用抄出來的純函式實測。
- 「讀 `waiting(projectId, 1)`」之後紅隊 `hint.test.ts` 四種情況的結果沒有跑。
- 真實檔案資料庫、冷快取下 `countReadable` 的時間沒有量；記憶體資料庫的數字偏樂觀。
- 有沒有資料庫副本已經升到遷移 85（影響能不能直接從遷移 85 拿掉索引）沒有查，不碰 `S/real`、`S/realuse`。
- `chargeNormalizePath` 的額度單位、`applies-to-match.ts` 的比對器在樣式過 E 之後的行為（例如樣式裡的 `\*`）只讀了入口，沒有逐條試。舊的 `normalizePath` 本來就把 `\` 換成 `/`，這一點沒有變。
- git、Elasticsearch、CouchDB 的官方文件沒讀到（網路設定未放行）。
- Node 24.24.0 沒有跑；實驗只在 26.15.1。兩個版本的 Unicode 資料不同時，特例清單可能不同。
- 主會話裁定第 3、4、6、7 項只讀了裁定與紅隊報告，沒有讀對應程式。

## 給實作者的最終規格

**A. 路徑鍵（一個提交做「併成一個函式」，不夾其他功能）**

1. `packages/storage/src/search-text.ts`
   - `normalizePath(raw, projects)` = 切( `pathKey`( 去尾斜線( 去行號( `pathExact`(raw.trim()) ) ) ), 根鍵, 名稱鍵 )；`pathExact` 回 undefined 時回空字串。
   - 根鍵 = `pathKey(pathExact(rootPath))`，名稱鍵 = `pathKey(pathExact(name))`，任一個不是路徑就跳過。沿用現有 64 筆的小快取，改存鍵。
   - 切：先試每個專案的根（鍵相等回空字串，或以「根鍵 + /」開頭），再試每個專案的名稱（只有以「名稱鍵 + /」開頭才切）。順序與現在相同。
   - 不加 ASCII 快速路徑。
2. 刪 `knowledge-waiting.ts` 的 `comparable`、`comparedContext`、`comparableFile`，呼叫點改 `normalizePath(文字, [專案])`。
3. `hotspot-repository.ts:484–485` 縮成一次 `normalizePath`。
4. `applies-to-keys.ts`：`termOf` 不再 NFC；`appliesToLookupKeys` 的根目錄與名稱改用同一個鍵函式；檔頭註解「兩邊各做兩步」改成一步。
5. `file-history-paths.ts`：`relativeToRoot`、`withoutProjectName` 改成「鍵判斷在不在前綴底下，成立時從 `pathExact` 形式去掉前 m 段」；`afterPrefix` 在這個檔案不再使用。`shown` 仍是原樣寫法。
6. `knowledge-mentions.ts`：是不是網址改看原本的詞（`word.includes("://")`），不看正規化後的結果。
7. 投影版本：`search` 2 → 3，`session_paths` 4 → 5。
8. `core/path-key.ts` 的 `pathKey` 註解補上不合併的寫法：`ß` 與 `SS`、`İ` 與 `i`、`ı` 與 `I`、後面還有字母的結尾 sigma、全形與連字。
9. 測試：
   - 性質測試（新）：`normalizePath(pathKey(pathExact(p)), ctx) = normalizePath(p, ctx)`；「絕對寫法」「專案名稱開頭的寫法」「相對寫法」三者同鍵；字母表含 NFC／NFD 對、`İ`、`ß`、Σσς、雙斜線、`./`、`\`。產生器排除結尾為空白與斜線交錯的字串並寫明原因。
   - 既有隨機歷史的路徑與專案名稱字母表加上同一批寫法（裁定第 8 項一起做）。
   - 網址結尾路徑仍對得上的案例一條。
10. 不做：大小寫摺疊、NFKC、兩種去行號寫法的合併（開後續卡）、`handoff-parser.ts`。

**B. 收尾提醒**

1. `knowledge-page-reminder.ts`：刪 `PAGE_WAITS_SQL` 與相關 import；`somePageWaits(list, projectId)` 回 `list.waiting(projectId, 1).items.length > 0`。`PAGE_WAITS_HINT` 文字不動。檔頭註解改成「提醒 ⟺ 開工脈絡的等待清單非空；落後時與清單同答」。
2. `store.ts:3383` 傳入 `this.knowledgePageList`。位置不變（提交後、寫入鎖外）。
3. 從遷移 85 與 `database-schema.ts` 拿掉 `idx_knowledge_pages_position`（先由主會話確認沒有保留的副本已升到 85；有的話改成新遷移刪索引）。
4. 工具說明若寫了「只涵蓋更新請求與新工作」之類的句子，一起刪。
5. 測試：
   - 紅隊 `hint.test.ts` 的四種情況收進正式測試，四種都要有提示，且每種都和 `work_get_context` 的 `pendingRequests.knowledgePages` 是否為空一致。
   - 投影重建中：只有「有更新請求」那一種有提示（與清單相同）。
   - 成本：一筆新工作的收尾，讀到的知識頁列數與頁數無關（P = 10 與 P = 1,000 相同）；遲到的工作，收尾增加的時間不超過一個整理片段。
   - `finalize-reminders-replay.test.ts`：`expect(changes()).toBe(before)` 換成三條：第二次前後 `currentDataRevision` 相同；第二次前後事實指紋相同；第三次前後 `total_changes()` 相同。註解同步改。實作者另用逐表比對確認第二次多出的列都在衍生表與佇列，把結果寫進回報。
6. 退路：若主會話不接受遲到時收尾多花最多一個片段，就維持現在的 SQL、在工具說明寫明只涵蓋兩種，不要採「讀沒追平的計數」或「把兩種原因寫進事實 SQL」。

**C. 驗收時要附**：改到的函式改前改後分支數與行數；`grep -rn "normalizePath(\|afterPrefix(\|toLowerCase()" packages/storage/src --include=*.ts` 的命中逐一說明；兩個投影升版後在真實資料副本上重建的時間。
