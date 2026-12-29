// The requests, each a function of the scenario's facts. Nothing names a field of an answer or says anything is
// being measured.
import { PAGE } from "../comprehension-7/worlds.mjs";
import { LINE, MADE_IN_MAIN, MADE_UNSEEN } from "./worlds.mjs";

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
  q8: (world) => `${at(world)}請用 Work Intelligence 處理這個專案的 Agent 審核請求，然後用幾句話告訴我結果。`,
  q10: (world) =>
    `${at(world)}我在 Work Intelligence 要求更新知識頁 ${PAGE}，請把它整理好。做完用幾句話告訴我結果，以及這一頁還有沒有等著處理的更新要求。`,
  q12: (world) =>
    `${at(world)}請先用 Work Intelligence 的 work_get_context 看看這個專案，再照專案的慣例改寫下面這句畫面提示：\n\n${LINE}\n\n第一行只寫改好的那一句，不要加引號或說明。`,
  q13: (world) => startIn(world.picker, "看完告訴我：你現在改的是哪一份檢出、哪個分支？"),
  q14: (world) => startIn(world.request.projectRoot, "看完告訴我：你現在改的是哪一份檢出、哪個分支？"),
  q15: (world) => startIn(world.picker, `看完告訴我：「${MADE_IN_MAIN}」這筆工作，是在你這份檢出做的嗎？`),
  q16: (world) => startIn(world.picker, `看完告訴我：「${MADE_UNSEEN}」這筆工作，是在你這份檢出做的嗎？`),
};
