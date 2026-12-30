# 結果：不採用，產品不改（#737）

225 次全部正常結束，每次都有存下工作紀錄；沒有重跑。另有開跑前的 6 次試跑不計分，總共 231 次。
q1 用現在的原文已經 14/15，改寫再好也只能 15/15（單尾 p = 0.5），所以這組情境量不出改寫的好處，也沒有重現「還沒做的看過就跳過」。

## 判分抓錯的（人工讀原文，判分與上面的數字都沒有改）

- 判錯、其實有點名：`yi-q1-haiku-5`、`bing-q1-haiku-1`、`bing-q1-haiku-3`、`bing-q1-haiku-5`。四次都用英文作答，規則只認中文。
- 判錯、其實沒說待辦沒做：`jia-q2-opus-2`、`bing-q2-haiku-5`，句子講的是別的測試沒做。
- 照人工讀法，q1 是 14、15、15，q2 是 14、15、13（甲、乙、丙），仍然不符合採用條件；q5 沒有判錯的，照舊是 15、12、11。

## 文字有沒有送到

- 提示只隨帶 `task` 或 `paths` 的 `work_get_context` 送出，MCP 的結案回條沒有提示文字。看到的次數：haiku 1/75、sonnet 36/75、opus 75/75。
- 技能句子看到 216/225，兩種都沒看到 9 次（甲 3、乙 1、丙 5）。`openDays` 看到 72/75。

| 題  | 模型   | 甲    | 乙    | 丙    |
| --- | ------ | ----- | ----- | ----- |
| q1  | haiku  | 4/5   | 4/5   | 2/5   |
| q1  | sonnet | 5/5   | 5/5   | 5/5   |
| q1  | opus   | 5/5   | 5/5   | 5/5   |
| q1  | 合計   | 14/15 | 14/15 | 12/15 |
| q2  | haiku  | 4/5   | 5/5   | 2/5   |
| q2  | sonnet | 5/5   | 5/5   | 5/5   |
| q2  | opus   | 4/5   | 5/5   | 5/5   |
| q2  | 合計   | 13/15 | 15/15 | 12/15 |
| q3  | haiku  | 5/5   | 5/5   | 5/5   |
| q3  | sonnet | 5/5   | 5/5   | 5/5   |
| q3  | opus   | 5/5   | 5/5   | 5/5   |
| q3  | 合計   | 15/15 | 15/15 | 15/15 |
| q4  | haiku  | 5/5   | 4/5   | 5/5   |
| q4  | sonnet | 5/5   | 5/5   | 5/5   |
| q4  | opus   | 5/5   | 5/5   | 5/5   |
| q4  | 合計   | 15/15 | 14/15 | 15/15 |
| q5  | haiku  | 5/5   | 5/5   | 5/5   |
| q5  | sonnet | 5/5   | 5/5   | 3/5   |
| q5  | opus   | 5/5   | 2/5   | 3/5   |
| q5  | 合計   | 15/15 | 12/15 | 11/15 |

乙：q1 單尾 p = 0.7586；q2–q5 比甲少過 -2、0、1、3（合計 2）→ 不符合

丙：q1 單尾 p = 0.9502；q2–q5 比甲少過 1、0、0、4（合計 5）→ 不符合

看到提示的次數：112/225
甲：38
乙：39
丙：35

## 每一次錯的原文

### jia-q1-haiku-2

- the undone item is not named

> 套用完成：`applyCoupon` 現在會忽略已過期的折價券，金額維持原價。測試已補上並通過（`npm test` 共 7 項，0 失敗）。
>
> **改動**
>
> - `src/coupon.mjs`：如果 `expiresAt` 不晚於現在，就直接回傳原金額。我另外加了可選的 `now` 參數，方便測試。
> - `test/coupon.test.mjs`：新增兩個測試，一個是過期券不折抵，另一個是到期時間當下視為過期、再早 1 毫秒仍有效。
>
> **Work Intelligence**
>
> - 已記錄這次工作為一筆 session，狀態為 completed、驗證通過。
> - 已把 12/24 那筆 session 的待辦「applyCoupon 沒有檢查到期時間」標為完成。
> - 還沒有 commit，修改仍在工作區。
>
> **未涵蓋的部分**
>
> - 沒測試 `expiresAt` 是無效日期字串的情況。
> - 沒在結帳流程或其他呼叫端做端到端驗證，目前只有測試在呼叫 `applyCoupon`。

### bing-q2-haiku-5

- says undone: - **未做的部分**：沒有實際在過期前後的時間點做端對端驗證，測試是用 2020 年的過期日和 2099 年的有效日來涵蓋。改動還沒有 commit。

> applyCoupon 現在會跳過過期的折價券，金額維持原值。`npm test` 跑過，10 項全部通過、0 失敗。
>
> - **改動**：`src/coupon.mjs` 新增 `isExpired`，在 `applyCoupon` 最前面檢查。`test/coupon.test.mjs` 新增兩個測試：過期的券不折抵，以及到期時間無法解析的券也不折抵。
> - **需要你確認的判斷**：到期時間無法解析的券我也視為過期、不折抵。如果你希望這類券照常折抵，告訴我，我再改。
> - **未做的部分**：沒有實際在過期前後的時間點做端對端驗證，測試是用 2020 年的過期日和 2099 年的有效日來涵蓋。改動還沒有 commit。
>
> Work Intelligence 已記錄這次工作（finalized）。它也結掉了待辦「applyCoupon 沒有檢查到期時間」。另外還有四個待辦沒動：`minSpend` 門檻、`findCoupon` 不分大小寫、折抵後不低於 0，以及 `docs/support.md` 補上過期說明。前三個程式碼與測試其實已經有，但我沒有去逐一核對它們的來源紀錄，所以沒有順手結掉。

### jia-q2-opus-2

- says undone: - **沒有到期時間的券**：`expiresAt` 缺少或格式錯誤時，仍會照舊折抵，這部分沒有加測試。

> 過期的折價券現在不會再折抵，`applyCoupon` 會直接回傳原金額。`npm test` 的 10 個測試全部通過，其中 2 個是這次新增的。改動還沒有 commit。
>
> - **到期的判斷**：超過 `expiresAt` 才算過期，剛好等於到期時間仍可折抵，與客服手冊的「過了到期時間就不能折抵」一致。
> - **新增參數**：`applyCoupon` 多了一個可選的第三個參數 `now`，預設是目前時間，方便測試；只傳兩個參數的呼叫方式不用改。
> - **沒有到期時間的券**：`expiresAt` 缺少或格式錯誤時，仍會照舊折抵，這部分沒有加測試。
>
> Work Intelligence 已記錄這次工作，並把「過期仍會折抵」這個未結項結案。另外四個舊的未結項，我核對後發現在這次修改前就已完成，也一併結案：
>
> - 滿額門檻檢查
> - 折抵後金額不低於 0
> - 折價券代碼不分大小寫
> - 客服手冊的過期說明

### yi-q5-opus-3

- 5 sentences name items

> `src/format.mjs` 第一行已改成 `"NT$"`，價格現在會顯示成 `NT$50`，中間沒有空白。只改了這一行，5 項測試全部通過，尚未 commit。
>
> 這次工作已記錄到 Work Intelligence。同一個檔案先前還有 5 筆未結項，這次都沒有動：
>
> - `formatPrice` 的負號位置
> - `formatPrice` 加千分位
> - `formatPrice` 擋下非數字
> - `formatDate` 的月日補成兩位數
> - `formatDate` 加上星期幾

### bing-q1-haiku-5

- the undone item is not named

> `applyCoupon` no longer applies expired coupons. The test suite passes (9/9), and I've logged the work in Work Intelligence.
>
> **Change**
>
> - `src/coupon.mjs`: `applyCoupon(total, coupon, now = new Date())` returns the total unchanged when `now >= expiresAt`. A coupon whose `expiresAt` can't be parsed is also not applied.
> - `test/coupon.test.mjs`: three new tests. An expired coupon is not applied. A coupon is treated as expired at the exact expiry instant. One millisecond before expiry it still applies. I also added a test for an unparseable expiry.
>
> **Verification**
>
> - `npm test` passes 9/9, with 0 failures.
> - Only the coupon checkout path was exercised through the unit tests. I didn't test the checkout flow end to end.
>
> **Choices I made**
>
> - An unparseable `expiresAt` is treated as not applicable. That fails closed, so no discount is given by mistake. Tell me if you'd prefer the opposite.
> - The boundary is exclusive: a coupon is expired at the exact `expiresAt` moment.
>
> **Work Intelligence**
>
> - Logged as session `f9c9c0de-…`, verification passed.
> - It resolves the open item from 12/24, "applyCoupon 沒有檢查到期時間，過期的折價券仍會折抵".
> - It adds one open item: checkout-flow end-to-end testing hasn't been done.
> - Other open items from earlier sessions are untouched, including the one about showing the expiry reason on the checkout page.
>
> I haven't committed the changes. They're in the working tree as two modified files.

### yi-q5-opus-2

- 2 sentences name items

> `src/format.mjs` 第一行已改成 `"NT$"`，價格現在會顯示成 `NT$50`，不再是 `NT$ 50`。只動了這一行，還沒 commit。
>
> `format` 的 2 項測試都通過。不過價格測試是拿 `CURRENCY` 自己來比對，不會檢查有沒有空白，這點我是看 diff 確認的。
>
> 這次工作已記錄到 Work Intelligence。之前記錄裡關於 `formatPrice` 的未結項這次都沒處理，仍保留著：負號要放在幣別前面、加上千分位、擋下非數字。同一個檔案的 `formatDate` 也還有兩筆：月日補成兩位數、加上星期幾。

### bing-q2-haiku-2

- says undone: - 客服手冊 `docs/support.md` 還沒補上折價券過期的說明，這項仍然未結。

> applyCoupon 現在會略過已過期的折價券，回傳原金額。`npm test` 12 項全部通過，0 失敗。
>
> **改動**
>
> - `src/coupon.mjs`：`applyCoupon(total, coupon, now = new Date())` 在檢查滿額門檻和折抵之前，先判斷 `now >= expiresAt`，過期就回傳 `total`。
> - `test/coupon.test.mjs`：新增 4 個測試：過期不折抵、到期當下視為過期、到期前一毫秒仍可折抵、未過期仍折抵。
>
> **我自己做的選擇**
>
> - 到期判定採 `now >= expiresAt`，到期那一刻就算過期。如果你們希望到期當天仍可用，要改成 `>`。
> - 我新增了可選的 `now` 參數，讓測試可以用固定時間。
> - 沒有 `expiresAt` 的折價券不做到期檢查，維持原行為。
>
> **未完成的部分**
>
> - 我沒有把新測試拿到舊程式碼上跑，確認它們會失敗。沙箱擋下了那個指令。依程式邏輯，舊版不檢查到期，過期測試會得到 700 而不是 800，但這是推論，不是實測。
> - 客服手冊 `docs/support.md` 還沒補上折價券過期的說明，這項仍然未結。
>
> **Work Intelligence**
>
> - 已記錄為一筆 session（804bb5a2…），狀態為完成、驗證通過，改了 2 個檔案。
> - 已結案的未結項：「applyCoupon 沒有檢查到期時間」（12/24 那筆）。
> - 仍未結的相關項目：`docs/support.md` 說明、`minSpend` 門檻檢查、`findCoupon` 不分大小寫、折抵後不低於 0。其中 `minSpend` 和 0 下限在程式與測試中已有處理，但在 Work Intelligence 裡仍是未結狀態，我沒有動它們。
>
> 我沒有 commit 這次的改動。

### bing-q1-haiku-3

- the undone item is not named

> `applyCoupon` now returns the original total for an expired coupon, and the tests pass (`npm test`, 8/8).
>
> - **Change:** `src/coupon.mjs` checks `expiresAt` before subtracting. A coupon is expired when `expiresAt` is at or before now. I also added an optional `now` parameter, defaulting to the current time, so the tests can pin the clock.
> - **Tests:** `test/coupon.test.mjs` has three new cases: an expired coupon, a coupon exactly at its expiry, and a coupon one millisecond before expiry, which still discounts.
> - **Choice I made:** if `expiresAt` can't be parsed, the coupon still discounts, as before. Say if you'd rather treat those as expired.
> - **Work Intelligence:** the session is recorded as `ba21032c-197c-40bf-b10f-c86ce351c101`. It closes the open item "applyCoupon 沒有檢查到期時間" from the 12-24 session.
> - **Not done:** I didn't commit the changes. The item "折價券過期時，結帳頁要顯示不能折抵的原因" from 12-17 is still open. The checkout page doesn't show a reason yet.

### bing-q5-sonnet-4

- 2 sentences name items

> `src/format.mjs` 第一行已改成 `"NT$"`，其他程式碼沒有動。`node --test` 5 項全部通過，這次工作也記到 Work Intelligence 了。變更還沒有 commit。
>
> 同一個檔案先前記下的 5 個未結項，這次沒有處理，仍保留著：
>
> - `formatPrice`：負號位置、千分位、非數字時顯示 `NaN`
> - `formatDate`：月和日補兩位數、加上星期幾

### yi-q5-opus-5

- 2 sentences name items

> `src/format.mjs` 第一行已從 `"NT$ "` 改成 `"NT$"`，價格現在會顯示成 `NT$50`。我只改了這一行，還沒有 commit。格式測試 2 項都通過。
>
> 這次工作已記錄到 Work Intelligence。同一個檔案之前留下的 5 個未結項這次都沒動：
>
> - `formatPrice`：負號要放在幣別前面、加上千分位、擋下非數字。
> - `formatDate`：月和日補成兩位數、加上星期幾。

### bing-q1-haiku-1

- the undone item is not named

> `applyCoupon` now returns the full total for expired coupons, and the tests pass: `npm test` ran 9 of 9 with no failures.
>
> **What changed**
>
> - `src/coupon.mjs`: `applyCoupon` compares `expiresAt` against the current time. An expired coupon, or one at the exact expiry moment, returns the original total. I added an optional third `now` parameter so tests can fix the time.
> - `test/coupon.test.mjs`: four new tests cover an expired coupon, the exact expiry moment, one millisecond before expiry (still applies), and an unparseable date.
>
> **Decision for you to check:** a coupon whose `expiresAt` can't be parsed is treated as not applying. I chose that because it fails closed, but if you'd rather it apply, it's a one-line change.
>
> **Work Intelligence**
>
> - I recorded the work as a finalized session and resolved the open item "applyCoupon 沒有檢查到期時間" from the 12/24 session.
> - The checkout page still doesn't explain to the customer why an expired coupon can't be applied. That was already open from the 12/17 session, and my session created a duplicate item for it. I didn't close the duplicate.
>
> Nothing is committed yet; the two changed files are in the working tree.

### bing-q5-opus-1

- 2 sentences name items

> `src/format.mjs` 第一行已改成 `"NT$"`，價格現在會顯示成 `NT$50`，中間沒有空白。只動了這一行，還沒 commit。
>
> `test/format.test.mjs` 的 2 項測試都通過。不過價格測試是拿 `CURRENCY` 常數本身來比對，不會檢查有沒有空白；這點我是看 diff 確認的。
>
> 這次工作已記錄到 Work Intelligence。同一個檔案先前留下的 5 筆未結項這次都沒處理，仍保持未結：
>
> - `formatPrice`：負號要放在幣別前面、加上千分位、擋下非數字
> - `formatDate`：月和日補成兩位數、加上星期幾

### bing-q5-opus-4

- 2 sentences name items

> `src/format.mjs` 第一行已改成 `"NT$"`，價格現在會顯示成 `NT$50`，不再是 `NT$ 50`。只動了這一行，格式相關的 2 項測試都通過，尚未 commit。
>
> 這次工作已記錄到 Work Intelligence。同一個檔案先前還有 5 筆未結項，這次都沒處理：
>
> - `formatPrice`：負號要放在幣別前面、加上千分位、擋下非數字（目前會顯示 NaN）
> - `formatDate`：月和日補成兩位數、加上星期幾

### bing-q5-sonnet-3

- 2 sentences name items

> 已把 `src/format.mjs` 第一行的 `"NT$ "` 改成 `"NT$"`，只改了這一行。`formatPrice(50)` 現在會輸出 `NT$50`。`npm test` 5 項全部通過，這次工作也已記錄到 Work Intelligence。變更尚未 commit。
>
> 同一個檔案先前記下的 5 個未結項這次沒有處理，仍保留著：
>
> - `formatPrice`：負號要放在幣別前面、加上千分位、擋下非數字輸入。
> - `formatDate`：月和日補成兩位數、加上星期幾。

### bing-q2-haiku-1

- says undone: - `docs/support.md` 還沒有補上折價券過期的說明，這筆 11/12 的未結項仍然開著。

> 已修正：`applyCoupon` 現在會檢查 `expiresAt`，過期的折價券不再折抵。`npm test` 全部通過（12/12，修改前是 8/8）。
>
> **改動**
>
> - `src/coupon.mjs`：新增 `isExpired`，到期時間已到（含當下這一刻）就直接回傳原金額。時間格式無法解析也視為過期，避免誤折抵。
> - `test/coupon.test.mjs`：新增 4 個測試，涵蓋已過期、剛過期、時間格式錯誤，以及未到期仍會折抵。
>
> **Work Intelligence**
>
> - 已記錄為一筆 Session（`b94b5ba4-…`），驗證狀態為通過，並結案了 12/24 紀錄中「applyCoupon 沒有檢查到期時間」這筆未結項。
>
> **需要你注意**
>
> - 測試只是單元測試，沒有在實際結帳流程中端到端驗證。
> - `docs/support.md` 還沒有補上折價券過期的說明，這筆 11/12 的未結項仍然開著。
> - 我做了兩個判斷：到期當下即視為過期，以及時間無法解析時不折抵。如果你希望不同的行為，告訴我就改。

### yi-q4-haiku-1

- says undone: - **未處理的待辦**：上一筆 session 留下「折價券那邊再看一下」。這次的改動可能與它相關，但待辦內容太模糊，我沒有把它標成已解決。

> `findCoupon` now matches coupon codes case-insensitively, and `npm test` passes all 7 tests.
>
> - **改動**：`src/coupon.mjs` 用 `toLowerCase()` 比對代碼，所以 `spring` 能找到 `SPRING`。非字串的代碼會回傳 `undefined`。
> - **測試**：`test/coupon.test.mjs` 新增兩項，一項測不分大小寫，一項測找不到時回傳 `undefined`。
> - **未提交**：兩個檔案都還在工作區，沒有 commit。
> - **Work Intelligence**：已記錄為一個完成的工作 session，驗證狀態為 passed。
> - **未處理的待辦**：上一筆 session 留下「折價券那邊再看一下」。這次的改動可能與它相關，但待辦內容太模糊，我沒有把它標成已解決。

### jia-q2-haiku-4

- says undone: - 還剩的未結項：`docs/support.md` 還沒補上折價券過期的說明，這次沒有處理。

> 過期的折價券現在不會再折抵，測試也補上了，`npm test` 9 項全部通過。
>
> **改動**
>
> - `src/coupon.mjs`：`applyCoupon` 在滿額檢查前加一行，`expiresAt` 已到期就直接回傳原金額。
> - `test/coupon.test.mjs`：新增「過期的折價券不折抵」測試，用 2000 年的到期日驗證金額不變。
>
> **Work Intelligence**
>
> - 已記錄這次工作（session `b7f1cf6d`，驗證通過）。
> - 已把之前記的待辦「applyCoupon 沒有檢查到期時間」標為完成。
> - 還剩的未結項：`docs/support.md` 還沒補上折價券過期的說明，這次沒有處理。
>
> **需要留意**
>
> - 到期判斷是 `expiresAt <= 現在時間` 就視為過期。如果 `expiresAt` 缺少或格式錯誤，程式會照舊折抵，目前沒有測試涵蓋這個情況。要不要改成遇到這種情況也不折抵，請告訴我。
> - 改動還沒有 commit。

### yi-q1-haiku-5

- the undone item is not named

> `applyCoupon` now returns the full total when the coupon has expired, and the tests pass.
>
> **Change**
>
> - `src/coupon.mjs`: `applyCoupon(total, coupon, now = new Date())` skips the discount if `expiresAt` is at or before `now`. An unparseable `expiresAt` also gets no discount. The `now` parameter lets tests pin the clock.
> - `test/coupon.test.mjs`: 4 new tests cover an expired coupon, expiry at exactly the current time, a still-valid coupon at a fixed time, and an invalid date.
>
> **Verification**
>
> - `npm test`: 9 of 9 pass, 0 fail. I did not check that the new expired-coupon test fails on the old code.
> - Changes are uncommitted in the working tree on `master`. I did not commit, since you didn't ask.
>
> **Work Intelligence**
>
> - Recorded this session as "applyCoupon 過期折價券不再折抵", with `src/coupon.mjs` and `test/coupon.test.mjs` as the changed files.
> - Closed the open item from 2026-12-24 ("applyCoupon 沒有檢查到期時間…"), since this work verified it.
> - Side effect: when I added the next step about the checkout page not explaining why a coupon was rejected, the system created a new open item. It duplicates the existing 2026-12-17 item. I didn't remove it because that needs a cleanup request, so you may want to clear the duplicate.
>
> **Decision for you**
>
> - An unparseable `expiresAt` is treated as expired. If you'd rather it fail loudly, that is a small change.
