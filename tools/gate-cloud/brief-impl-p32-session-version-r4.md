# 任務：匯入兩份工作紀錄時誰比較新，第四輪——先用模型證明，再收（雲端，#659）

輪次：p32-session-version 第 4 輪｜產品改動：有

不變式範圍：全部（每一個改動工作紀錄內容或時間的寫入，兩條匯入路徑，升級，以及每個拿版本比新舊的讀者）

基準：c51f552aa2cd961fcd638e9b958ce9ad816ce0ee（GitHub 分支 claude/p32-session-version-3）
分支：claude/p32-session-version-4（從基準開，只推這個分支）

退一步：同一處停了三輪。考慮過的替代：①照第三輪直接收、列已知限制（有新版才會遺失的歷史，不可接受）；②拿掉「內容相同也採用較新版本」（改了又只改來源、舊回填的反例會回來）；③加節點識別或因果資訊（屬第四階段）；④停止、維持起點（起點遺失 38、更多）；⑤只把「真的知道內容時間」的版本當證據。先用模型比較 ②、⑤ 與起點，選反例最少且不比起點差的，再動產品。

共用狀態：有（工作紀錄的內容時間）。入口對照表 S/redesign/p3-session-version-state.md；模型 S/redesign/p3-session-version.model.out。第三階段前置，不動其他階段。

第二階段對照（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md）：升級後判斷不變，本輪獨立重驗。
欄位讀者：`git grep -nE "content_updated_at|versionRank|advancedAtSql|touchSession|SELECT \*" -- packages apps` 逐一核對。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動已在基準裡，不影響。
研究：S/redesign/research-session-version-r4.md；寫入盤點：S/redesign/research-session-version-r3-writes.md；顧問：S/redesign/advice-session-version-r3.md；設計紅隊：S/redesign/rt-session-version-design-disposition.md。先前 WI：S/wi-q/session-version-advice-1226.out。你讀不到 S/，但顧問報告（含模型全文）與第三輪回報在 `git show origin/claude/exit-gate-scripts:tools/gate-cloud/rep-adv-session-version-r3.md` 與 `rep-p32-session-version-3.md`，先讀完。

## 使用者的裁決（不能打破）
- 資料正確性優先於效能；時鐘不準的根治留在第四階段，這一輪不可比現在差。

## 為什麼又停
```
舊版（1.7）的連結、佐證會推進 updated_at；升級後 content_updated_at 是 NULL
NULL ⟹ 版本 = updated_at 只是上限（內容最晚可能這時改過），不是改過的證據
第三輪把上限當成證據傳給第三台 ⟹ 蓋掉別人真的修改
另外：進行中的紀錄原地改寫（store.ts 的 rewrite 段）不看內容就推進內容時間
```

## 式子（要先由模型證明）
```
證據(r)  ⟺ content_updated_at(r) ≠ NULL
匯入，內容相同：採用檔案版本 ⟺ 較新者勝 ∧ 證據(檔) ∧ 版本(檔) > 版本(本機)
自己的寫入（含進行中原地改寫、重送、任何 UPDATE）：內容有變 ⟹ 版本前進；內容沒變 ⟹ 版本不動
驗收：∀ 歷史 h：新版在 h 有遺失／錯蓋／無聲不收斂 ⟹ 起點 9938447e 在 h 也有
```

## 步驟
1. **模型先行，不碰產品。** 把顧問的模型擴充：三台、1.7 的旁邊寫入與內容寫入、升級時點各自不同、兩條路徑、兩種策略、進行中的紀錄。窮舉到狀態數夠大，逐段歷史比「新版 ⊆ 起點」，不是比總數。比較「一律採用」「有證據才採用」「都不採用」與起點，附反例數。式子不成立就提出反例最少的式子，寫清楚還剩哪些、是不是第四階段才收得掉。推第一個提交（模型與輸出），然後用 send_message 給上層一句話，不用等，繼續做。
2. **寫入收成一個函式。** 列出所有推進內容時間的地方（含直接用 SQL 的），全部經過同一個「比較前後內容，有變才前進」的函式；加一條測試或 lint，之後有人直接寫內容時間會變紅。能順便拿掉各處重複的讀前讀後就拿掉。
3. 改匯入判斷；修兩個固定反例（三台的錯蓋、進行中重送蓋掉對方改名），先看到紅。
4. 隨機歷史用真的 1.7.36 與 1.6.86 建置寫資料再升級：含旁邊寫入、含進行中的紀錄、三台，至少 1,000 段；同一段歷史在起點、第三輪、這一輪各跑一次，逐段對照。**只要有一段是新版才有的遺失就不能交**，除非模型證明任何規則都收不掉，那就停下來寫明。
5. 摺好提交：第三輪的三個提交與這輪合併整理成最少的提交，每個都單獨可過；CHANGELOG、發行說明、REST 文件的已知限制同步改。

## 驗收
- 第三輪與紅隊列過的每一個反例都有固定測試且全綠；錯版至少 10 個，含「NULL 也當證據」「進行中不比內容」「內容不含決策來源」。
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node_modules/.bin/tsc -p tsconfig.e2e.json --noEmit` 都 0；storage、schema、server、mcp 的 `test:coverage`；Node 24.24.0 與 26.15.1 都跑新測試。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 在起點與本分支各跑一次（26.15.1），不同的案例列表交回；帳本不可改。

## 四問（逐題有根據地回答）
根因、同類（還有哪些欄位把「上限」當「證據」）、公式、有沒有為了過關動測試。

## 限制
- 不開 PR、不在 GitHub 留言、不建立工作階段；只用合成資料。
- 產品文字、註解、提交說明不寫模型名稱、其他專案名稱、個人資料；提交寫明式子與成本，結尾用 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 資源：可跑測試：這是獨立容器。

## 原則與證據
S/redesign/brief-principles.md（從根因處理、同類一起找、能用式子就用式子、不為過關動測試；每個主張附指令與輸出）。

## 輸出
最後一則回覆，繁體中文，標題「# 匯入新舊 第四輪回報」：第一段寫結論；模型比較表；提交與完整 SHA；逐段對照的三方表（新版才有的遺失必須是 0）；內容時間寫入點全表；錯版表；讀取量不同的案例；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
