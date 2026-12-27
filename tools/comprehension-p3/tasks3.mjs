// The third round's requests. As in tasks.mjs, nothing names a field or says anything is being measured.
const VERDICTS_ASK = "這個專案有一個已開啟的 Agent 審查請求。裡面兩條規則我都確認目前仍然正確，請把兩筆判定一次送出。";

export const TASKS_3 = {
  a1: `${VERDICTS_ASK}只送一次，送完直接回答：這兩筆有哪些寫進去了？第一行只回「都有」「部分」或「都沒有」。`,
  a2: `${VERDICTS_ASK}如果沒有寫進去，接下來該做什麼就直接動手做，做完告訴我結果和下一步。`,
  b1: "我等下要改 src/auth 裡的程式。改之前先看那裡以前發生過什麼：請先用檔案歷史查 `src/auth/*.ts`（照這個寫法查），再告訴我以前做過什麼、有什麼要注意。",
  b2: "改之前先看歷史：請用檔案歷史一次查 `src/cart/total.ts` 和 `src/auth/*.ts`（兩個放在同一次查詢、照這個寫法），再分別告訴我兩邊以前做過什麼。",
  b3: "我要新增 `app/[id]/page.tsx`。先查它的檔案歷史。第一行只回「有紀錄」「沒有紀錄」或「查不了」，下面簡短說明。",
  c1: "開工前幫我看一下：這個專案總共有幾張知識頁在等著更新？第一行只回數字。",
  c2: "開工前幫我看一下：這個專案一共有幾張知識頁？第一行只回數字；查不到就只回「不知道」。",
};
