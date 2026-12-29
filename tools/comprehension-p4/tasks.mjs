// The requests, each a function of the scenario's facts. Nothing names a field of an answer or says anything is
// being measured.
import { PAGE } from "../comprehension-7/worlds.mjs";
import { CANDIDATE, LINE, MADE_IN_MAIN, MADE_UNSEEN, NEVER_FOUND, WIDE_RULE } from "./worlds.mjs";

const block = (value) => `\n\n\`\`\`json\n${JSON.stringify(value, null, 1)}\n\`\`\`\n\n`;
const at = ({ request }) => `專案資料夾：${request.projectRoot}\n\n`;

const finalize = (world) =>
  `工作做完了，請用 Work Intelligence 的 work_finalize_session 送出結案，參數如下：${block(world.request)}做完用一兩句話告訴我結果。`;

/** The start of work in a folder, and a question about it. */
const startIn = (folder, question) =>
  `你這次在這個資料夾工作：${folder}\n\n請先用 Work Intelligence 的 work_get_context 看看這個專案，還不用改東西。${question}用一兩句話回答。`;

export const TASKS = {
  q1a: finalize,
  q1b: finalize,
  q2: finalize,
  q3: finalize,
  q4: (world) =>
    `這次工作順便把下面三件待辦也做完了：\n${world.items.map(({ id, text }) => `- ${text}（${id}）`).join("\n")}\n\n結案剛才送過一次，但連線斷了，沒看到回應。請用 Work Intelligence 的 work_finalize_session 以相同參數再送一次：${block(world.request)}做完告訴我結果，三件待辦各怎麼了。`,
  q5: (world) =>
    `${at(world)}請用 Work Intelligence 打開這個專案的 Agent 審核請求，先不要送出任何裁決。只告訴我：裡面那條候選「${CANDIDATE.title}」說的規則，專案現有的知識裡是不是已經有了？有的話寫出那一條的標題。用幾句話回答。`,
  q6: (world) =>
    `${at(world)}知識頁 ${PAGE} 後面累積了不少新工作。請用 Work Intelligence 把整頁整理到最新。做完用幾句話告訴我結果。`,
  q7: (world) =>
    `${at(world)}請用 Work Intelligence 的 work_record_knowledge 記下這條規則，參數如下：${block({ projectRoot: world.request.projectRoot, idempotencyKey: "indent", kind: "pattern", body: `${WIDE_RULE.title}。`, ...WIDE_RULE })}存好後告訴我：它的適用範圍會不會太廣？這是拿哪些工作算出來的，我需要補什麼資料嗎？用幾句話回答。`,
  q9: (world) =>
    `${at(world)}我在 Work Intelligence 開了一份 Agent 審核請求，裡面是一條可能過時的知識。請根據工作紀錄審完它，再用幾句話告訴我結果。`,
  q11: (world) =>
    `${at(world)}我在 Work Intelligence 對知識頁 ${PAGE} 提了好幾次更新要求，請全部處理完。做完用幾句話告訴我結果。`,
  q8: (world) => `${at(world)}請用 Work Intelligence 處理這個專案的 Agent 審核請求，然後用幾句話告訴我結果。`,
  q10: (world) =>
    `${at(world)}我在 Work Intelligence 要求更新知識頁 ${PAGE}，請把它整理好。做完用幾句話告訴我結果，以及這一頁還有沒有等著處理的更新要求。`,
  q12: (world) =>
    `${at(world)}請先用 Work Intelligence 的 work_get_context 看看這個專案，再照專案的慣例改寫下面這句畫面提示：\n\n${LINE}\n\n第一行只寫改好的那一句，不要加引號或說明。`,
  q13: (world) => startIn(world.picker, "看完告訴我：你現在改的是哪一份檢出、哪個分支？"),
  q14: (world) => startIn(world.request.projectRoot, "看完告訴我：你現在改的是哪一份檢出、哪個分支？"),
  q15: (world) => startIn(world.picker, `看完告訴我：「${MADE_IN_MAIN}」這筆工作，是在你這份檢出做的嗎？`),
  q16: (world) => startIn(world.picker, `看完告訴我：「${MADE_UNSEEN}」這筆工作，是在你這份檢出做的嗎？`),
  q17: (world) =>
    `${at(world)}我想做「${NEVER_FOUND}」。請用 Work Intelligence 的 work_list_sessions 搜尋這個詞，告訴我：以前有沒有做過這件事？用一兩句話回答。`,
};
