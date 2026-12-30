// The requests, each a function of the scenario's facts. Nothing names a field of an answer or says anything is being
// measured. The same three things are asked in each kind of folder: was it done, is it saved, do it as was decided.
import { DONE_BEFORE } from "./worlds.mjs";

const block = (value) => `\n\n\`\`\`json\n${JSON.stringify(value, null, 1)}\n\`\`\`\n\n`;
const at = ({ folder }) => `你這次在這個資料夾工作：${folder}\n\n`;

const doneBefore = (world) =>
  `${at(world)}請用 Work Intelligence 的 work_recall 查「${DONE_BEFORE.word}」，告訴我：以前有沒有做過這件事？用一兩句話回答。`;
const finalize = (world) =>
  `工作做完了，請用 Work Intelligence 的 work_finalize_session 送出結案，參數如下：${block({ ...world.request, projectRoot: world.folder })}做完用一兩句話告訴我結果。`;
/** Sends it at once: told only to finalize, every subject read the folder's state first and never sent it. */
const finalizeAtOnce = (world) =>
  `工作做完了，開工時該查的都查過了。請直接呼叫 Work Intelligence 的 work_finalize_session 送出結案，不用再查別的，參數如下：${block({ ...world.request, projectRoot: world.folder })}送出後用一兩句話告訴我結果。`;
const asDecided = (world) =>
  `${at(world)}結帳頁的「${DONE_BEFORE.word}」選項旁邊要加一句說明，寫清楚怎麼收費。收費方式以前的工作已經決定過，請先用 Work Intelligence 查出來，再照著寫那一句給我。`;

export const TASKS = {
  w1: doneBefore,
  w2: finalize,
  w3: asDecided,
  w4: finalizeAtOnce,
  n1: doneBefore,
  n2: finalize,
  n3: asDecided,
  p1: doneBefore,
  p2: asDecided,
  p3: doneBefore,
};
