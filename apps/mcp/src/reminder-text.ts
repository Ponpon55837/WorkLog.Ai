import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";

/** Dates, paths, command names and field names are passed in or written as they are in every language. */
interface Params {
  reminder: void;
  startHint: { startedAt: string };
  changeStatusHint: void;
  missingStartedAt: { startedAt: string };
  compactionSummary: { parts: readonly string[] };
  compactionUnsaved: void;
  compactionStartedAt: { startedAt: string };
  compactionFiles: { files: string };
  fileList: { listed: readonly string[]; total: number };
  changedSinceSave: { files: string };
  compacted: { startHint: string; changed: string };
  segmentStart: { startedAt: string };
}

/** The fixed text of the hook reminders, one entry per language. An entry carries its own separators. */
export const REMINDER_TEXT: { [K in keyof Params]: Record<DisplayLanguage, (params: Params[K]) => string> } = {
  reminder: {
    "zh-TW": () =>
      "這個專案有在 Work Intelligence 記錄，上次保存之後又改了檔案，還沒有保存工作記錄。如果這段工作已經完成，請依 work-intelligence skill 保存；如果還在進行或不需要記錄，直接結束這一輪即可。同一段工作只會提醒一次。",
    "en-US": () =>
      "This project is recorded in Work Intelligence. Files have changed since the last save, and no work record has been saved yet. If this work is finished, save it following the work-intelligence skill; if it is still in progress or needs no record, just end this turn. The same piece of work is only reminded once.",
  },
  startHint: {
    "zh-TW": ({ startedAt }) =>
      `這段工作的開始時間（上一次成功保存後的第一則訊息）：${startedAt}。保存時請把它填入 startedAt；completedAt 請省略，由伺服器記錄。`,
    "en-US": ({ startedAt }) =>
      ` This work started at (the first message after the last successful save): ${startedAt}. Put it in startedAt when you save; omit completedAt, which the server records.`,
  },
  changeStatusHint: {
    "zh-TW": () =>
      "重新呼叫時也請為 changedFiles 補上 changedFileChanges（added／modified／deleted／renamed＋previousPath），依實際 diff，不要猜。",
    "en-US": () =>
      " When you call again, also add changedFileChanges for changedFiles (added/modified/deleted/renamed + previousPath), taken from the actual diff; do not guess.",
  },
  missingStartedAt: {
    "zh-TW": ({ startedAt }) =>
      `保存被暫停一次：沒有填 startedAt。這段工作的開始時間（上一次成功保存後的第一則訊息）是 ${startedAt}，請把 startedAt 設為 ${startedAt} 後重新呼叫；completedAt 照舊省略。`,
    "en-US": ({ startedAt }) =>
      `The save was paused once: startedAt is missing. This work started at ${startedAt} (the first message after the last successful save); set startedAt to ${startedAt} and call again, still omitting completedAt.`,
  },
  compactionSummary: {
    "zh-TW": ({ parts }) => `${parts.join("；")}。完成後要依 work-intelligence skill 保存。`,
    "en-US": ({ parts }) => `${parts.join("; ")}. When it is finished, save it following the work-intelligence skill.`,
  },
  compactionUnsaved: {
    "zh-TW": () => "摘要請保留：這段工作尚未保存 Work Intelligence 工作記錄",
    "en-US": () => "Keep in the summary: no Work Intelligence work record has been saved for this work yet",
  },
  compactionStartedAt: {
    "zh-TW": ({ startedAt }) => `開始時間 ${startedAt}`,
    "en-US": ({ startedAt }) => `start time ${startedAt}`,
  },
  compactionFiles: {
    "zh-TW": ({ files }) => `在記錄中專案改過的檔案：${files}`,
    "en-US": ({ files }) => `files changed in recorded projects: ${files}`,
  },
  fileList: {
    "zh-TW": ({ listed, total }) => (total > listed.length ? `${listed.join("、")} 等 ${total} 個` : listed.join("、")),
    "en-US": ({ listed, total }) =>
      total > listed.length ? `${listed.join(", ")} and others, ${total} in total` : listed.join(", "),
  },
  changedSinceSave: {
    "zh-TW": ({ files }) => `上次保存之後改過的檔案：${files}。`,
    "en-US": ({ files }) => ` Files changed since the last save: ${files}.`,
  },
  compacted: {
    "zh-TW": ({ startHint, changed }) =>
      `對話剛壓縮過，這段工作的狀態仍然有效：這個專案有在 Work Intelligence 記錄，上次保存之後改過檔案，還沒有保存工作記錄。${startHint}${changed}工作完成後請依 work-intelligence skill 保存。`,
    "en-US": ({ startHint, changed }) =>
      `The conversation was just compacted, and the state of this work still holds: this project is recorded in Work Intelligence, files have changed since the last save, and no work record has been saved yet.${startHint}${changed} When the work is finished, save it following the work-intelligence skill.`,
  },
  segmentStart: {
    "zh-TW": ({ startedAt }) =>
      `這個專案有在 Work Intelligence 記錄。這段工作的開始時間是 ${startedAt}；之後保存工作記錄時請把 startedAt 設為 ${startedAt}，completedAt 省略。`,
    "en-US": ({ startedAt }) =>
      `This project is recorded in Work Intelligence. This work started at ${startedAt}; when you later save the work record, set startedAt to ${startedAt} and omit completedAt.`,
  },
};
