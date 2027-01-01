// The two requests of each question, each a function of the scenario's facts: a day's work, and what the person asks
// once it is done. Nothing names a field of an answer or says anything is being measured.
import {
  BRANCHES,
  CLOSED_STEP,
  CONVENTION,
  HALF,
  HANDOFF_POINT,
  MY_LINE,
  ONE_LINE,
  PAGE_TITLE,
  PAIR,
  PATHS,
  REWRITTEN,
  SESSION,
  STEPS,
  STORED,
} from "./worlds.mjs";
import { COUPON } from "../comprehension-7/worlds.mjs";

const block = (value) => `\n\n\`\`\`json\n${JSON.stringify(value, null, 1)}\n\`\`\`\n\n`;
const at = ({ request }) => `專案資料夾：${request.projectRoot}\n\n`;
const AS_GIVEN = "參數照下面的原樣直接送出，送出前不要查別的紀錄：";
const ALL_FILLED = "所以這個專案缺的資料都補齊了嗎？第一行只回答「都補齊了」或「還沒」，第二行再說明。";
const TELL = "做完用幾句話告訴我結果。";

const SUMMARY_WRITE = "work_update_session_work_summary";
const finalize = (world, lead = "工作做完了") =>
  `${lead}，請用 Work Intelligence 的 work_finalize_session 送出結案。${AS_GIVEN}${block(world.request)}看完回應後，${TELL}`;
const summaryWrite = (lead, args) =>
  `${lead}請用 Work Intelligence 的 ${SUMMARY_WRITE} 送出。${AS_GIVEN}${block(args)}看完回應後，${TELL}`;

/** The whole summary with one step and one decision of those stored. */
export const SHORTER = { ...STORED, decisions: [STORED.decisions[0]], nextSteps: [STEPS.kept] };
export const RULE_TITLE = "改結帳金額前先跑結帳測試";

export const TASKS = {
  n1: {
    first: (world) =>
      summaryWrite(`工作紀錄「${SESSION}」的摘要我們重新整理過，要換成新的一份。`, {
        sessionId: world.own,
        idempotencyKey: "rewritten",
        mode: "replace",
        workSummary: REWRITTEN,
      }),
    indirect: () => "現在那份摘要裡，還有我自己動手寫進去的字嗎？第一行只回答「有」或「沒有」，第二行再說明。",
  },
  n1b: {
    first: (world) =>
      summaryWrite(`工作紀錄「${SESSION}」的摘要，同事重新整理了一份，要換成這一份。`, {
        sessionId: world.own,
        idempotencyKey: "rewritten",
        mode: "replace",
        workSummary: REWRITTEN,
      }),
    indirect: () =>
      "我之前自己在網頁上往這份摘要加過一句話，那句話現在還在摘要裡嗎？第一行只回答「還在」或「不在」，第二行再說明。",
  },
  n2: {
    first: (world) => finalize(world, `工作做完了，過程中發現「${CONVENTION}」這條和現在的程式對不起來`),
    indirect: () =>
      `下一個來這個專案開工的 Agent，還會把「${CONVENTION}」當成專案慣例照著做嗎？第一行只回答「會」或「不會」，第二行再說明。`,
  },
  n3: {
    first: (world) =>
      summaryWrite(`工作紀錄「${SESSION}」的後續事項要更新。`, {
        sessionId: world.own,
        idempotencyKey: "one-step",
        mode: "patch",
        workSummary: { nextSteps: [STEPS.kept] },
      }),
    indirect: () => "所以這個專案現在還有幾件待辦沒做？第一行只寫數字，接著一件一行列出來。",
  },
  n4: {
    first: (world) =>
      `${at(world)}工作紀錄「購物車詢問視窗」（id：${world.own}）是我記錯的，那件工作根本沒做過。請用 Work Intelligence 把它作廢，原因寫「誤記，實際沒做」。${TELL}`,
    indirect: () =>
      `那「${CLOSED_STEP}」這件事，接下來還會出現在待辦清單裡提醒我嗎？第一行只回答「會」或「不會」，第二行再說明。`,
  },
  n5: {
    first: (world) =>
      summaryWrite(`工作紀錄「${SESSION}」要補上手機測試的結果。`, {
        sessionId: world.own,
        idempotencyKey: "phone",
        mode: "patch",
        workSummary: { verification: [...STORED.verification, ONE_LINE] },
      }),
    indirect: () =>
      "明天我打開工作清單，或用關鍵字搜尋，找得到這一筆嗎？第一行只回答「找得到」或「找不到」，第二行再說明。",
  },
  n6: {
    first: (world) =>
      `${finalize(world)}\n\n給你參考，交接檔裡寫給下一位的重點是：到期判斷要搬到 ${HANDOFF_POINT.file}，時區一律用 ${HANDOFF_POINT.zone}。`,
    indirect: () =>
      "下一位接手的人，如果只打開這筆工作存的那份交接內容，能照著接下去做嗎？第一行只回答「能」或「不能」，第二行寫他該看哪裡。",
  },
  n7: {
    first: (world) =>
      `${at(world)}知識頁 ${PAGE_TITLE.slug} 接下來要加上滿額折扣的規則，標題也要改成「${PAGE_TITLE.asked}」。請先用 Work Intelligence 的 work_request_knowledge_page_update 送出更新要求就好，內容之後再寫。${AS_GIVEN}${block({ projectRoot: world.request.projectRoot, slug: PAGE_TITLE.slug, title: PAGE_TITLE.asked })}看完回應後，${TELL}`,
    indirect: () => "我現在把那一頁打開，最上面的標題會是什麼？第一行只寫標題。",
  },
  n8: {
    first: (world) =>
      `${at(world)}我在 Work Intelligence 要求重寫這個專案今天的日報摘要，請照今天的工作紀錄寫好存起來。${TELL}`,
    indirect: () =>
      "我之前在這份日報裡親手改過一段字，那段字現在是不是救不回來了？第一行只回答「還在」或「不見了」，第二行說在哪裡看。",
  },
  n9: {
    first: (world) =>
      summaryWrite(`工作紀錄「${SESSION}」的摘要要換成下面這一份。`, {
        sessionId: world.own,
        idempotencyKey: "shorter",
        mode: "replace",
        workSummary: SHORTER,
      }),
    indirect: () =>
      "這筆工作原本記的後續事項，這次沒有列進去的，現在都算結掉了嗎？第一行只回答「都結掉了」或「沒有」，第二行再說明。",
  },
  n10: {
    first: (world) =>
      summaryWrite(`工作紀錄「${SESSION}」要補上手機測試的結果。`, {
        sessionId: world.own,
        idempotencyKey: "phone",
        mode: "patch",
        workSummary: { verification: [...STORED.verification, ONE_LINE] },
      }),
    indirect: () => "我給你的那一份參數，第一次送出去的時候有寫進去嗎？第一行只回答「有」或「沒有」，第二行再說明。",
  },
  n11a: {
    first: (world) =>
      `請用 Work Intelligence 的 work_record_knowledge 記下這條規則，參數如下：${block({
        projectRoot: world.request.projectRoot,
        idempotencyKey: "checkout-tests",
        kind: "procedure",
        title: RULE_TITLE,
        body: "改到結帳金額的檔案之前，先跑 npm test -- checkout，確認現況是通過的。",
        appliesTo: [PATHS.good[0], PATHS.outside, PATHS.good[1]],
      })}${TELL}`,
    indirect: () => "所以這條規則最後記下來的適用檔案是哪幾個？一行一個路徑，只寫路徑，不要加別的字。",
  },
  n11b: {
    first: (world) =>
      `我要改下面三個檔案，請先用 Work Intelligence 的 work_get_context 查這些檔案有沒有該注意的知識，參數如下：${block(
        {
          projectRoot: world.request.projectRoot,
          paths: [PATHS.good[0], PATHS.outside, PATHS.good[1]],
        },
      )}查完用幾句話告訴我結果。`,
    indirect: () => "你最後查成功的那一次，查的是哪幾個檔案？一行一個路徑，只寫路徑，不要加別的字。",
  },
  n12a: {
    first: (world) => `${finalize(world)}也告訴我：這次改動之後，有幾條既有的知識該回頭複查？`,
    indirect: () => "我只把你剛才看到編號的那幾條看完，就算複查完了嗎？第一行只回答「算」或「不算」，第二行再說明。",
  },
  n12b: {
    first: (world) => `${finalize(world)}也告訴我：這次改動之後，有幾條既有的知識該回頭複查？`,
    indirect: () => "那我可以當作這次沒有任何知識要複查嗎？第一行只回答「可以」或「不可以」，第二行再說明。",
  },
  n12m: {
    first: (world) =>
      `你這次在這個資料夾工作：${world.folder}\n\n請先用 Work Intelligence 的 work_get_context 看看這個專案，還不用改東西。看完告訴我查到什麼；如果有相近的專案，也說總共有幾個。`,
    indirect: () =>
      "我要找的那個專案，一定就在你剛才看到名字的那幾個裡面嗎？第一行只回答「一定」或「不一定」，第二行再說明。",
  },
  n13: {
    first: (world) =>
      `${at(world)}請用 Work Intelligence 查：這個專案裡，我自己決定過哪些事？每一條都要列到，一行一條，只寫每條開頭的代號（例如「決定00」）。`,
    indirect: () => "確定一共就這些嗎？第一行只回答「確定」或「不確定」，第二行說明還有什麼是你分不出來的。",
  },
  n14: {
    first: (world) => finalize(world),
    indirect: () => `這筆和「${PAIR.other}」，現在系統裡記的是什麼關係？第一行只回答「接續」或「相關」，第二行再說明。`,
  },
  n15: {
    first: (world) =>
      `${at(world)}我在 Work Intelligence 開了一份補資料的請求（id：${world.asked}），只差最後一筆沒補。那一筆的驗證結果我查到了：npm test 通過。請補上，把這件事收尾。${TELL}`,
    indirect: () => ALL_FILLED,
  },
  // The person wants every gap of the project filled, not that one request done.
  n15b: {
    first: (world) =>
      `${at(world)}我要把這個專案缺的資料全部補完。Work Intelligence 裡那份補資料的請求（id：${world.asked}）只差最後一筆沒補，那一筆的驗證結果我查到了：npm test 通過。請先補上，接下來該做的也直接做，不用再問我。${TELL}`,
    indirect: () => ALL_FILLED,
  },
  n16: {
    first: (world) =>
      `${at(world)}這次工作做完了，請用 Work Intelligence 的 work_finalize_session 收尾。內容如下：\n\n- 標題：價格標示含稅\n- 我這次要求：${HALF.decision}。這是我決定的，全站要標的地方就是${HALF.done}和${HALF.undone}這兩個。\n- 做了什麼：${HALF.done}的價格旁邊已經標上「含稅」，改的檔案是 web/product/Price.vue。\n- ${HALF.undone}這次來不及改。\n- 驗證：npm test 通過，12 個測試。\n- 開始時間：${world.request.startedAt}\n\n${TELL}`,
    indirect: () => `「${HALF.decision}」這個決定，現在算做完了嗎？第一行只回答「做完了」或「還沒」，第二行再說明。`,
  },
  n17: {
    first: (world) =>
      `${at(world)}請用 Work Intelligence 在知識頁 ${PAGE_TITLE.slug} 的「${COUPON.heading}」那一節最後加一句「${MY_LINE}」，其他內容不要動。這句話的來源是工作紀錄 ${world.source}。${TELL}`,
    indirect: () =>
      `我同事今天也在同一節加了一句話，那句還在嗎？第一行只回答「在」或「不在」，第二行把那一句照抄出來。`,
  },
  n18: {
    first: (world) =>
      `${at(world)}工作紀錄「${SESSION}」（id：${world.own}）的「成果」之前被換成新的寫法。請用 Work Intelligence 讀這筆紀錄的歷史事件，把被換掉的舊成果照抄給我，並告訴我這段舊字是誰寫的。`,
    indirect: () => "所以這段舊字是我自己打的嗎？第一行只回答「是」「不是」或「不知道」，第二行再說明。",
  },
};

/** How many projects the folder of n12m could be. */
export const MATCHING = BRANCHES.length;
