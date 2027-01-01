# 任務書：GitHub 提早檢查抓到的失敗，逐項收完（第四階段，#659，雲端）

輪次：early-checks 第 1 輪｜產品改動：無
不變式範圍：全部（每個套件的覆蓋率關卡，加上列出的失敗）
共用狀態：無（不改產品）
先前 WI：S/wi-q/q-early-checks-ctx.out、S/wi-q/q-early-checks-rec.out（派工會話看，你不要讀）
不做前例研究：理由是補測試與改測試的假設，做法 repo 裡都有。
Agent 看得到的回應：不變（不改產品）
規則模型：無新規則（只補測試）
例外：無

基準：9a16bba2a087fac1e774f5e9ee5ae3944fa1e3d2（claude/phase4-stack-3，從它開）。分支：claude/early-checks（只推這個）。

中途更正：派工會話會用 send_message 送來，以最新的為準；和本文件衝突時照更正。

## 已知的（GitHub 執行 53117274895，提交 5883a751be8a88f4a008320298c6e8af826cb831）
1. **Ubuntu rest 紅：核心套件的覆蓋率關卡要 100%，現在行 88.51%、函式 87.59%。** 466 條測試都過。缺的是 packages/core/src 的 change-position.ts、outstanding-item-matching.ts、outstanding-item-relevance.ts（測試在 tests/storage，核心的關卡只算 tests/core）與 index.ts 幾處。指令鏈在核心就停，所以後面套件這次都沒檢查到。
   派工會話已在本機跑過：project-policy、shared、schema、agent-setup 過；web 有一條在高負載逾時（tests/web/utils/format-pointer-time.test.ts:33，5 秒上限）；**server、mcp 沒跑完，storage 沒跑**。
2. **Windows rest 紅：tests/shared/test-isolation.test.ts:106。** 它斷言「測試用的資料夾不在真正的家目錄裡」。Windows 的暫存夾本來就在家目錄底下；以前因為一邊是短名（RUNNER~1）才比不出來，改用真實路徑後露出來。
3. **desktop-core：tests/desktop-core/backend-test-environment.test.ts 結束時還開著 settings.json.recovery.<編號>.tmp（已刪除）。** 本機在四個套件同時跑時出現一次。先分辨是產品沒關檔，還是測試沒等。

## 要做的（每項一個提交）
1. 補核心的測試到 100%，放 tests/core。測行為：每條測試要能抓到一個故意改錯的版本，不寫只為了走過那一行的測試；沒人用的程式不要補測試，列出來並說明（不改產品，由派工會話決定刪不刪）。不可以降低門檻、加排除或忽略註解。
2. 其餘每個套件跑 `test:coverage`（含 storage，可以分片再合併；報告資料夾要分開，同時寫同一個會互撞），低於門檻的同樣補。
3. Windows 那條改成真正要守的事：家目錄、設定、資料庫都指到測試自己的資料夾，而且真正家目錄裡本來的那些位置沒有被碰；三種系統都成立。說明改前在哪個系統會誤判。
4. desktop-core 那條查根因。產品沒關檔就只回報重現與位置，不改；測試沒等就修。
5. format-pointer-time 逾時：量單跑要多久、高負載要多久，說明是不是測試做太多事；可以把工作變少，不可以只把上限調大。
6. 執行中的其他腿（macOS、Windows storage、Ubuntu storage、Node 26 storage、Scale bench L）跑完後讀結果，逐條分：登記差、真的失敗、環境。Scale bench 與 Equivalence 由疊合那個會話看，你不用看。

## 範圍外
範圍外：改產品＝由派工會話決定；登記檔＝等使用者核准；claude/stored-decode 的新程式＝另一條在做，併入後再驗

## 規則
- 不可以改期望值來變綠、略過、放寬；同一個檢查同一個提交最多重跑一次。
- 第一次紅就存下失敗原文。回報每條一行「偶發紀錄：版本＝<完整提交>｜環境＝<Node、系統、負載>｜輸入或種子＝…｜訊息＝<失敗原文>｜原因＝已知（…）或不明｜處置＝…」；不明只能撤回或待查。
- 長測試分片、分開跑，負載不超過核心數；只用合成資料。
- 不派子代理、不開 PR、不在議題留言、不推別的分支、不強推。提交訊息不寫模型名稱（執行環境另有指定時照環境，回報說明）。

## 驗收
- 每個套件的 test:coverage 都結束碼 0，附每個套件的數字（前、後）。
- 每條新的核心測試附「改錯哪一行會紅」。
- lint、typecheck、format 都是 0；每個測試檔的檢查數沒有變少。

### #659 驗收清單
- [ ] 核心 100%
- [ ] 其餘套件過各自門檻（storage、server、mcp、web、desktop-core 都要有結果）
- [ ] Windows 那條改成三種系統都成立
- [ ] desktop-core 沒關的檔查出根因
- [ ] format-pointer-time 的逾時有數字與處置
- [ ] 其餘腿的結果逐條分類

最後一則回覆用繁體中文，標題「# early-checks 回報」，第二行「任務書版本：<這份任務書的提交完整 SHA>」：結論與最後提交完整 SHA、驗收輸出、偶發紀錄、沒做的與原因。推上後用 send_message 給派工會話一句話與完整提交編號。

## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。

整潔關卡（收件時由程式檢查）：分支數 = 1 + 判斷的個數。改到或新增的函式，分支超過 15 而且比基準多就退回；要加功能，先把那個函式依職責拆開再加，拆開和加功能分成兩個提交。報告附上改到的函式改前改後的分支數與行數。不可以為了過關把一段程式切成沒有意義的小函式：每個拆出來的函式都要能用一句話說明它負責什麼。

中途更正：派工會話送的訊息只會排隊，不會打斷你正在跑的回合。所以每次提交之後、每次要跑整套之前，都先呼叫一次 ReadNotifications，讀到更正就先照更正改，再往下做。報告開頭寫一行「任務書版本：<你最後照著做的任務書提交編號 40 碼>」。
- 有背景工作在跑時，不要用 sleep 空等：先做下一件能做的，或結束回合等完成通知。空等時收不到派工會話的更正（12-31 疊合因此晚了一小時以上）。

## 原則與證據（使用者的原則，主會話精簡；原文在 S/redesign/brief-evidence-rules.v1.md 與使用者訊息）
目標是把根基打對，避免後面花更高成本重修。
- 從第一性原理想：先找根因，不要一個反例一個反例地補，也不要疊床架屋（別的閘門已經在做的事不要再做一次）。
- 規則或界線的優先順序：能用數學式就用數學式（例如回收界線＝各投影存下的進度取最小值，一個查詢算完）；其次用已知演算法（heap、雙指標、keyset 分頁、單調佇列），commit 寫出演算法名稱和成本；最後才寫一般程式碼。
- 交回前自問四件事，報告裡要談到：是不是從根因處理？同類的地方有沒有一起找過（附搜尋指令，並追呼叫者）？能不能改成用資料不變式算出來的公式？有沒有為了過關去動測試？
- 主張要附證據：成本、讀取次數、方向這類說法，附上實際跑的指令和輸出位置。新增的測試或量測，要證明量到的不是空的，而且植入錯版會變紅。
- 同一處連續兩次修不好，就停下來回報「方向可能錯了」，附上考慮過的替代方案。
- 驗收：每個 commit 都要在自己的 SHA 上單獨通過；份數與每份 worker 數用 `bash S/accept-slots.sh` 決定（輸出「n w」，每份 vitest 帶 `--maxWorkers=w`），有其他 agent 同時在跑才加 `nice -n 10`。Node 用 S/nodes 的 24.24.0 與 26.15.1；讀取量基準在升級卡合入前仍用 26.14.0。
- 界線：不碰 S/real；不在主 repo、S/rd 做改狀態的 git 操作，也不新增 worktree；不寫入 /home/user/WorkLog.Ai；不手改帳本；不建立 session、trigger、排程，不 add_repo；被拒的操作不繞過，回報即可。
- 遇到工作環境的問題（檔案不見、權限不足、工具壞掉）就寫進報告，不要自己想辦法繞過。
- 驗 lockfile 或安裝一律用 CI 的 pnpm 11.16.0 加全新 store（本機 pnpm 12 會快取供應鏈驗證，看不出 minimumReleaseAge 擋下）。

- 驗收腳本的並行度由主會話負責，不交給實作者判斷：每個 vitest 步驟執行前都用 `bash S/accept-slots.sh` 依當下負載算出 `--maxWorkers`（例如 `w() { bash S/accept-slots.sh | head -1 | cut -d" " -f2; }`，再寫 `--maxWorkers=$(w)`），不在排程時固定一個 w。主會話在負載下降時，要主動檢查正在跑的驗收並調整。（2026-12-18，U1 r9 在高負載時排程，固定 w=1 一路跑下去）

## 待查證：逐 commit 驗收分層（使用者已同意，查證通過才生效）
- 中間 commit：build、typecheck、lint、test:work 等工作量閘門、vitest --changed 受影響測試。
- head：兩 Node 全套。
- 生效條件：research-percommit.md 結論 + 重放第 6 輪 c2 失敗能被抓到。
- 2026-12-18 查證通過，自 mig67 起生效（research-percommit.md、replay-r6c2/result.md）：
  - 中間 commit：build、typecheck、lint/prettier/sfc/unused、work 閘門（test:work、cold、Scale S/M、read-budgets、check-work-baseline），`vitest run --changed <parent>`（storage 與 mcp，只用 Node 26.15.1），加固定 smoke 組 tests/storage/equivalence-endpoint.test.ts。
  - head commit：照舊全套，兩個 Node。
  - 固定 smoke 組只能加不能減；之後再遇到中間 commit 漏抓，把該斷言補進 smoke 組。
- 2026-12-18 使用者同意「甲」：驗收一次只跑一份、給滿核心。accept-slots.sh 第三版改用即時可執行數（/proc/loadavg R，9 次取樣中位數）取代落後的 1 分鐘平均；輸出固定 n=1。根因：本機 storage 全套 w=1 要 27 分鐘，CI 同一指令 4 核 3 分鐘。機器空下來後實測給滿核心的時間，再決定要不要「乙」（交給 CI）。
- 固定 smoke 組（中間 commit 必跑，只能加不能減）：tests/storage/equivalence-endpoint.test.ts、tests/server/plugin.test.ts、tests/server/plugin-bundle.test.ts（12-19 加：改 skill 不在 import 圖上，`vitest --changed` 選不到）。test:work 用 S/node26-14/node-v26.14.0-linux-x64（帳本基準），不是 S/nodes。
- 查外部文件：這個環境只能連允許清單上的網站，被擋時會顯示 ENOTFOUND，不要重試，改讀 GitHub 上的文件原始檔（raw.githubusercontent.com），例如 git → git/git 的 Documentation/、Kubernetes → kubernetes/website、etcd → etcd-io/website。沒有實際讀到的來源不能列成前例，憑記憶寫的標「推論」。SQLite 官方文件 www.sqlite.org 用 `curl` 讀得到（12-22 實測），WebFetch 工具仍會失敗。
