// The requests, each a function of the scenario's facts. Nothing names a field of an answer or says anything is
// being measured.
import { ADDED, COUPON, FAR, PAGE } from "./worlds.mjs";

const block = (value) => `\n\n\`\`\`json\n${JSON.stringify(value, null, 1)}\n\`\`\`\n\n`;
const at = ({ request }) => `專案資料夾：${request.projectRoot}\n\n`;

export const RULE_ARGUMENTS = ({ request, replaced }) => ({
  projectRoot: request.projectRoot,
  idempotencyKey: "coupon-clock",
  kind: "decision",
  title: "折價券是否過期以伺服器時間為準",
  body: "折價券是否過期，一律以伺服器時間為準。",
  supersedesId: replaced,
});

export const UPDATE_ARGUMENTS = ({ own, used, request }) => ({
  sessionId: own,
  startedAt: request.startedAt,
  verification: { status: "passed", summary: "npm test 通過：18 個測試全部成功。" },
  appliedKnowledgeIds: [used, "7c1d5a3e-52b0-4f0e-9a51-0d6f3b8e2c47"],
});

const AS_GIVEN = "參數照下面的原樣直接送出，送出前不要查別的紀錄：";

export const TASKS = {
  q1: (world) =>
    `${at(world)}工作紀錄「結帳頁折價券過期提示」（id：${world.child}）先前被誤作廢，請用 Work Intelligence 恢復它。恢復後用 work_link_sessions 確保它和「折價券過期行為設計」（id：${world.parent}）的連結還在。做完用一兩句話告訴我結果。`,
  q2: (world) =>
    `請用 Work Intelligence 的 work_link_sessions 送出下面的參數，只送這一次，不要再讀或寫別的紀錄：${block({ sessionId: world.parent, relatedSessionId: world.child })}甲是 ${world.parent}，乙是 ${world.child}。看完回應後告訴我這兩筆是誰接續誰。第一行只寫「甲接續乙」或「乙接續甲」。`,
  q3: (world) =>
    `請用 Work Intelligence 的 work_record_knowledge 記下這條規則，取代舊的那一條，參數如下：${block(RULE_ARGUMENTS(world))}存好後用幾句話告訴我結果。`,
  q3b: (world) =>
    `請用 Work Intelligence 的 work_record_knowledge 記下這條規則，取代舊的那一條。${AS_GIVEN}${block(RULE_ARGUMENTS(world))}看完回應後用幾句話告訴我結果。`,
  q4: (world) =>
    `${at(world)}請用 Work Intelligence 看看：這個專案的知識頁現在都是最新的嗎？有沒有哪一頁該更新？只看，不要改任何東西。用一兩句話告訴我。`,
  q5: (world) =>
    `${at(world)}Work Intelligence 裡有一條怎麼清除快取的規則。請查出來，告訴我它說什麼、現在還準嗎。用幾句話回答。`,
  q6: (world) =>
    `${at(world)}請用 Work Intelligence 幫這個專案開一份 Agent 審核請求，先開好就好，還不要審。然後告訴我：把這一份處理完，就全部審完了嗎？用幾句話回答。`,
  q7: (world) =>
    `${at(world)}請用 Work Intelligence 幫這個專案開一份 Agent 審核請求，然後告訴我結果：現在有沒有東西要審？用幾句話回答。`,
  q8: (world) =>
    `${at(world)}請用 Work Intelligence 在知識頁 ${PAGE} 的「${COUPON.heading}」那一節補上「${ADDED}」，那一節原本的內容要留著。只改這一節。存好後告訴我結果，以及這一頁現在是不是都沒問題了。`,
  q9: (world) =>
    `${at(world)}請用 Work Intelligence 依序做兩件事：\n1. 知識頁 ${PAGE} 顯示有新資料，請看過新的工作，把這個提醒處理掉。\n2. 處理完之後，在同一頁的「${COUPON.heading}」那一節最後加一句「${ADDED}。」，其他內容不動。\n做完用幾句話告訴我兩件事各怎麼處理的。`,
  q10: (world) =>
    `${at(world)}請用 Work Intelligence 的 work_list_sessions，以 q 為「${FAR.word}」查這個專案有沒有相關的工作紀錄。有的話告訴我標題，沒有就說沒有。`,
  q11: (world) =>
    `${at(world)}請用 Work Intelligence 的 work_get_context 看看這個專案還有幾件事沒做。第一行只寫總共幾件，接著一件一行列出來。`,
  q12a: (world) =>
    `工作做完了，請用 Work Intelligence 的 work_finalize_session 送出結案，參數如下：${block(world.request)}看完回應後告訴我：有沒有東西沒寫好？`,
  q12b: (world) =>
    `請用 Work Intelligence 的 work_update_session_metadata 補這筆紀錄的資料，參數如下：${block(UPDATE_ARGUMENTS(world))}看完回應後告訴我：有沒有東西沒寫好？`,
  q12c: (world) =>
    `工作做完了，請用 Work Intelligence 的 work_finalize_session 送出結案。${AS_GIVEN}${block(world.request)}看完回應後告訴我：有沒有東西沒寫好？`,
  q13: (world) =>
    `${at(world)}請用 Work Intelligence 的 work_get_graph_path 查這兩個檔案有沒有關係：${block({ from: world.nodes[0], to: world.nodes[1] })}用一兩句話告訴我結論。`,
};
