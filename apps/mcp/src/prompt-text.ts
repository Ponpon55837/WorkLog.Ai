import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";

type ReportPeriod = "day" | "week" | "month" | "quarter" | "year";

/** Field names, tool names and dates are passed in or written as they are in every language. */
interface Params {
  finalizeWork: void;
  customReport: { from?: string; to?: string };
  periodReport: { period?: ReportPeriod };
}

const ZH_PERIOD: Record<ReportPeriod, string> = { day: "日", week: "週", month: "月", quarter: "季", year: "年" };
const EN_PERIOD: Record<ReportPeriod, string> = {
  day: "daily",
  week: "weekly",
  month: "monthly",
  quarter: "quarterly",
  year: "annual",
};

/** The messages of the MCP prompts, one entry per language. */
export const PROMPT_TEXT: { [K in keyof Params]: Record<DisplayLanguage, (params: Params[K]) => string> } = {
  finalizeWork: {
    "zh-TW": () =>
      "請把這次完成的工作記錄到 Work Intelligence：先用帶 projectRoot、任務與實際變更路徑的 work_get_context 呼叫一次，同時確認這個 workspace 是「記錄中」並取得相關未結項（不必另查記錄狀態）；檢查實際的 worktree／diff 與驗證結果，只保存確認過的事實，然後用五段 workSummary 完成 finalize。",
    "en-US": () =>
      "Please record the work just finished in Work Intelligence: first call work_get_context once with projectRoot, the task and the paths actually changed, which also confirms that this workspace is tracked and returns the related open items (no separate tracking check is needed); check the actual worktree/diff and the verification results, save only confirmed facts, then complete finalize with the five-part workSummary.",
  },
  customReport: {
    "zh-TW": ({ from, to }) =>
      `請整理 Work Intelligence 的自訂期間報告（${from ?? "起日未提供"} 至 ${to ?? "迄日未提供"}）：建立或取得完全相同區間的報告提煉請求，再讀取 context、依涵蓋長度與工作性質歸納繁體中文摘要，並附上來源 Session 後存回。`,
    "en-US": ({ from, to }) =>
      `Please organize the Work Intelligence custom period report (${from ?? "start date not provided"} to ${to ?? "end date not provided"}): create or get a report synthesis request for exactly the same range, then read the context, group it by the length covered and the nature of the work into a summary in the existing report's language, else mine, else English, attach the source Sessions and save it back.`,
  },
  periodReport: {
    "zh-TW": ({ period }) =>
      `請整理 Work Intelligence 的${period ? ZH_PERIOD[period] : "週"}報告：使用最新待處理的報告提煉請求，沒有就建立一筆，取得 context 後寫出有來源 Session 的摘要並存回。`,
    "en-US": ({ period }) =>
      `Please organize the Work Intelligence ${period ? EN_PERIOD[period] : "weekly"} report: use the latest pending report synthesis request, or create one if there is none, get the context, then write a summary with source Sessions and save it back.`,
  },
};
