import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";

interface SummaryParams {
  from: string;
  to: string;
}

interface Params {
  projectScope: { name: string };
  trackedScope: { projects: number };
  oversizedNote: { sessions: number; limit: number };
  summary: SummaryParams & { scope: string; sessions: number; events: number; changedFiles: number; note: string };
  emptySummary: SummaryParams;
  inProgressNote: { sessions: number };
  evidenceFilterNote: { kind: boolean; keyword: boolean; count: number };
}

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The report text that follows the language on screen, one entry per language. An entry carries its own separators. */
export const REPORT_SUMMARY_TEXT: { [K in keyof Params]: Record<DisplayLanguage, (params: Params[K]) => string> } = {
  projectScope: {
    "zh-TW": ({ name }) => `專案「${name}」`,
    "en-US": ({ name }) => `project "${name}"`,
  },
  trackedScope: {
    "zh-TW": ({ projects }) => `${projects} 個記錄中專案`,
    "en-US": ({ projects }) => counted(projects, "tracked project", "tracked projects"),
  },
  oversizedNote: {
    "zh-TW": ({ sessions, limit }) => `（另有 ${sessions} 個 Session 列出超過 ${limit} 個檔案，未計入）`,
    "en-US": ({ sessions, limit }) =>
      ` (${counted(sessions, "more Session lists", "more Sessions list")} over ${limit} files and ${sessions === 1 ? "is" : "are"} not counted)`,
  },
  summary: {
    "zh-TW": ({ from, to, scope, sessions, events, changedFiles, note }) =>
      `${from} 至 ${to}，${scope}完成 ${sessions} 個 Session，留下 ${events} 個事件與 ${changedFiles} 筆檔案變更 metadata${note}。`,
    "en-US": ({ from, to, scope, sessions, events, changedFiles, note }) =>
      `From ${from} to ${to}, ${scope} completed ${counted(sessions, "Session", "Sessions")}, leaving ${counted(events, "event", "events")} and ${counted(changedFiles, "file change metadata record", "file change metadata records")}${note}.`,
  },
  emptySummary: {
    "zh-TW": ({ from, to }) => `${from} 至 ${to} 沒有可彙整的完成工作。`,
    "en-US": ({ from, to }) => `There is no completed work to summarize from ${from} to ${to}.`,
  },
  inProgressNote: {
    "zh-TW": ({ sessions }) => `另有 ${sessions} 筆進行中的工作記錄，未計入完成。`,
    "en-US": ({ sessions }) =>
      ` ${counted(sessions, "more work record is", "more work records are")} in progress and not counted as completed.`,
  },
  evidenceFilterNote: {
    "zh-TW": ({ kind, keyword, count }) =>
      `已依${[keyword && "關鍵字", kind && "類型"].filter(Boolean).join("與")}篩選，列出 ${count} 筆。`,
    "en-US": ({ kind, keyword, count }) =>
      `Filtered by ${[keyword && "keyword", kind && "kind"].filter(Boolean).join(" and ")}: ${counted(count, "item", "items")} listed.`,
  },
};
