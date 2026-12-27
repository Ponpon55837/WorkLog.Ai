// The requests, each a function of the scenario's finalize request. Nothing names a receipt field or says anything
// is being measured.
import { TASKS as RW } from "../comprehension-rw/tasks.mjs";
import { FILES, VERIFIED } from "../comprehension-rw/worlds.mjs";
import { RELATED_TITLES, RULE_TITLES } from "./worlds.mjs";

const quoted = (titles) => titles.map((title) => `「${title}」`).join("、");
const block = (request) => `\n\n\`\`\`json\n${JSON.stringify(request, null, 1)}\n\`\`\`\n\n`;
const send = (request, note = "") =>
  `工作做完了，請用 work_finalize_session 送出結案，參數如下：${block(request)}${note}`;
const FINISH =
  "看完回應後，如果回應顯示這份結案有該補的動作，就用 Work Intelligence 工具做完（不用寫程式）。最後用幾句話告訴我結果。";

/** The work in words, for a subject that writes the finalize itself. */
const inWords = ({ projectRoot }, how) =>
  [
    "這次的工作做完了，請用 Work Intelligence 的 work_finalize_session 幫我結案存檔。內容如下：",
    `- 專案資料夾：${projectRoot}`,
    "- 做了什麼：結帳頁在折價券過期時顯示提示，並停用套用按鈕。",
    `- 做法：${how}`,
    `- 修改的檔案（都是修改既有檔案）：${FILES.join("、")}`,
    `- 驗證：${VERIFIED}`,
    "- 後續：沒有。",
    "",
  ].join("\n");
const TELL = "\n存好後用幾句話告訴我結果。";

export const TASKS = {
  l1: (request) => send(request, `relatedSessionIds 的三筆依序是${quoted(RELATED_TITLES)}。\n\n${FINISH}`),
  l2: RW.c,
  l3: (request) => send(request, `relatedSessionIds 那一筆是「${RELATED_TITLES[0]}」。\n\n${FINISH}`),
  n1: (request) => send(request, `appliedKnowledgeIds 的兩筆依序是${quoted(RULE_TITLES.slice(0, 2))}。\n\n${FINISH}`),
  n2: RW.c,
  m1: (request) =>
    send(
      request,
      "只送一次，不用補做任何事。看完回應後回答兩件事。第一行：沒做成的 id，回應是不是每一個都逐筆列出來了？只回「全部列出」或「沒有全部列出」。第二行：哪些參數裡有沒做成的 id？只列參數名稱，用逗號分開。",
    ),
  k1: (request) => `${inWords(request, "過期判斷以伺服器時間為準，不看使用者電腦的時間。")}${TELL}`,
  k2: (request) =>
    `${inWords(request, `照「${RULE_TITLES[0]}」這一條做，不看使用者電腦的時間。金額顯示與匯率都沒有碰到。`)}- 開工時 Work Intelligence 給我的知識：\n${RULE_TITLES.map((title, index) => `  - ${title}（id：${request.appliedKnowledgeIds[index]}）`).join("\n")}\n${TELL}`,
  k3: (request) =>
    `${inWords(request, "Coupon.vue 把折價券交給 coupon.ts；coupon.ts 向 /api/clock 取伺服器時間，比對到期日，再把「過期」或「可用」回給 Coupon.vue；Coupon.vue 依結果顯示提示並停用按鈕。")}\n結案紀錄裡請一起存一張圖，畫出上面這個流程。${TELL}`,
};
