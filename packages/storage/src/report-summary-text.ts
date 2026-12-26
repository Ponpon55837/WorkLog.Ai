import type {
  ReportInsightKind,
  ReportWorkState,
  SessionVerificationFilter,
  VerificationSummary,
  WorkReport,
} from "@work-intelligence/core";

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

export type ReportRiskCode = "not_supplied" | "not_run" | "failed" | "gaps" | "no_handoff" | "no_files";

interface Wording {
  label: string;
  detail: string;
}

type Worded<T> = Record<DisplayLanguage, (params: T) => Wording>;

interface MarkdownParams {
  title: void;
  period: { period: WorkReport["period"] };
  reportType: { value: string };
  range: SummaryParams;
  previousRange: SummaryParams;
  scope: { value: string };
  allProjects: void;
  timeZone: { value: string };
  coverageHeading: void;
  currentCut: void;
  previousCut: void;
  listed: { shown: number; total: number };
  coverageRule: void;
  summaryHeading: void;
  comparisonHeading: void;
  metric: void;
  thisPeriod: void;
  previousPeriod: void;
  change: void;
  sessions: void;
  events: void;
  changedFiles: void;
  oversizedRule: void;
  completedHeading: void;
  noCompleted: void;
  verificationHeading: void;
  status: void;
  count: void;
  passed: void;
  passedWithGaps: void;
  failed: void;
  notRun: void;
  notSupplied: void;
  risksHeading: void;
  noRisks: void;
  riskSources: { count: number };
  decisionsHeading: void;
  noDecisions: void;
  inProgressHeading: void;
  inProgressRule: void;
  moreInProgress: { count: number };
  started: { at: string };
  completed: { at: string };
  updated: { at: string };
  spanningHeading: void;
  spanningRule: void;
  startedEarlier: void;
  continuedLater: void;
  updatedInPeriod: void;
  trendHeading: void;
  date: void;
  slotsHeading: void;
  slot: void;
  projectsHeading: void;
  noProjects: void;
  project: void;
  sourceSessions: void;
  evidenceHeading: void;
  noEvidence: void;
  sourceIds: { ids: readonly string[] };
  aside: { text: string };
  times: { parts: readonly string[] };
}

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

const VERIFICATION_STATUS: Record<DisplayLanguage, Record<VerificationSummary["status"], string>> = {
  "zh-TW": { passed: "Passed", failed: "Failed", in_progress: "進行中", not_run: "未執行" },
  "en-US": { passed: "Passed", failed: "Failed", in_progress: "In progress", not_run: "Not run" },
};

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

/** A data risk is a code and the Sessions it names; `count` is their number. */
export const REPORT_RISK_TEXT: Record<ReportRiskCode, { kind: ReportInsightKind; wording: Worded<{ count: number }> }> =
  {
    not_supplied: {
      kind: "verification",
      wording: {
        "zh-TW": ({ count }) => ({
          label: "Verification 尚未回報",
          detail: `${count} 個 Session 沒有結構化 verification；不能只根據文件內容推測結果。`,
        }),
        "en-US": ({ count }) => ({
          label: "Verification not reported",
          detail: `${counted(count, "Session has", "Sessions have")} no structured verification; do not guess the result from what a document says.`,
        }),
      },
    },
    not_run: {
      kind: "verification",
      wording: {
        "zh-TW": ({ count }) => ({
          label: "Verification 明確標示未執行",
          detail: `${count} 個 Session 由 Agent 明確回報 verification 尚未執行；Agent 應再確認是否能補回 passed 或 failed。`,
        }),
        "en-US": ({ count }) => ({
          label: "Verification marked as not run",
          detail: `The Agent reported that verification was not run for ${counted(count, "Session", "Sessions")}; it should check whether passed or failed can be filled in.`,
        }),
      },
    },
    failed: {
      kind: "verification",
      wording: {
        "zh-TW": ({ count }) => ({
          label: "Verification 失敗",
          detail: `${count} 個 Session 回報 failed，請回到來源工作檢查驗證事件。`,
        }),
        "en-US": ({ count }) => ({
          label: "Verification failed",
          detail: `${counted(count, "Session", "Sessions")} reported failed; check the verification events in the source work.`,
        }),
      },
    },
    gaps: {
      kind: "verification",
      wording: {
        "zh-TW": ({ count }) => ({
          label: "Verification 部分驗證",
          detail: `${count} 個 Session 回報 passed，但列出未驗證的範圍（verification.gaps）；這是當時的涵蓋範圍，之後可能已由其他 Session 補驗。`,
        }),
        "en-US": ({ count }) => ({
          label: "Verification partially done",
          detail: `${counted(count, "Session", "Sessions")} reported passed but listed what was not verified (verification.gaps); that was the coverage at the time, and a later Session may have verified it.`,
        }),
      },
    },
    no_handoff: {
      kind: "metadata",
      wording: {
        "zh-TW": ({ count }) => ({
          label: "Handoff snapshot 未保存",
          detail: `${count} 個 Session 沒有可追溯的 raw handoff snapshot。`,
        }),
        "en-US": ({ count }) => ({
          label: "Handoff snapshot not saved",
          detail: `${counted(count, "Session has", "Sessions have")} no raw handoff snapshot to trace back to.`,
        }),
      },
    },
    no_files: {
      kind: "metadata",
      wording: {
        "zh-TW": ({ count }) => ({
          label: "變更檔案 metadata 未提供",
          detail: `${count} 個 Session 沒有 changed files metadata；請由 Agent 檢查工作樹後補回，這不代表工作沒有完成。`,
        }),
        "en-US": ({ count }) => ({
          label: "Changed files metadata not supplied",
          detail: `${counted(count, "Session has", "Sessions have")} no changed files metadata; the Agent should check the working tree and fill it in. This does not mean the work is unfinished.`,
        }),
      },
    },
  };

/** A hotspot among the report page's risks: a file that several of the period's Sessions changed. */
export const REPORT_HOTSPOT_TEXT: Worded<{ path: string; sessions: number; failed: number; notRun: number }> = {
  "zh-TW": ({ path, sessions, failed, notRun }) => ({
    label: `熱點：${path}`,
    detail:
      `本期 ${sessions} 筆 Session 修改` +
      (failed > 0 ? `，其中 ${failed} 筆驗證失敗` : "") +
      (notRun > 0 ? `，${notRun} 筆未執行驗證` : "") +
      "。",
  }),
  "en-US": ({ path, sessions, failed, notRun }) => ({
    label: `Hotspot: ${path}`,
    detail:
      `Changed by ${counted(sessions, "Session", "Sessions")} in this period` +
      (failed > 0 ? `, ${failed} with failed verification` : "") +
      (notRun > 0 ? `, ${notRun} with verification not run` : "") +
      ".",
  }),
};

/** The fixed text of a Session's evidence; `event` and `attached` evidence holds none that differs by language. */
export const REPORT_EVIDENCE_TEXT: {
  handoff: Worded<void>;
  verification: Worded<VerificationSummary>;
  changedFiles: Worded<{ count: number }>;
} = {
  handoff: {
    "zh-TW": () => ({ label: "Handoff snapshot", detail: "Closing handoff 已保存為 raw snapshot。" }),
    "en-US": () => ({ label: "Handoff snapshot", detail: "The closing handoff is saved as a raw snapshot." }),
  },
  verification: {
    "zh-TW": ({ status, summary, gaps }) => ({
      label: `Verification ${VERIFICATION_STATUS["zh-TW"][status]}`,
      detail: [
        summary ?? "Agent 提供了 verification 狀態。",
        ...(gaps?.length ? [`未驗證範圍 ${gaps.length} 項。`] : []),
      ].join(" "),
    }),
    "en-US": ({ status, summary, gaps }) => ({
      label: `Verification: ${VERIFICATION_STATUS["en-US"][status]}`,
      detail: [
        summary ?? "The Agent gave a verification status.",
        ...(gaps?.length ? [`${counted(gaps.length, "item", "items")} not verified.`] : []),
      ].join(" "),
    }),
  },
  changedFiles: {
    "zh-TW": ({ count }) => ({
      label: "Changed files metadata",
      detail: `記錄 ${count} 個檔案變更；不等同 Git commit。`,
    }),
    "en-US": ({ count }) => ({
      label: "Changed files metadata",
      detail: `${counted(count, "file change", "file changes")} recorded; not the same as a Git commit.`,
    }),
  },
};

/** Every fixed word of the basic report's Markdown, with the punctuation that puts a line together. */
export const REPORT_MARKDOWN_TEXT: {
  [K in keyof MarkdownParams]: Record<DisplayLanguage, (params: MarkdownParams[K]) => string>;
} = {
  title: {
    "zh-TW": () => "Work Intelligence 工作報告",
    "en-US": () => "Work Intelligence work report",
  },
  period: {
    "zh-TW": ({ period }) =>
      ({ day: "日報", week: "週報", month: "月報", quarter: "季報", year: "年報", custom: "自訂期間" })[period],
    "en-US": ({ period }) =>
      ({
        day: "Daily",
        week: "Weekly",
        month: "Monthly",
        quarter: "Quarterly",
        year: "Yearly",
        custom: "Custom period",
      })[period],
  },
  reportType: {
    "zh-TW": ({ value }) => `報告類型：${value}`,
    "en-US": ({ value }) => `Report type: ${value}`,
  },
  range: {
    "zh-TW": ({ from, to }) => `報告區間：${from} 至 ${to}`,
    "en-US": ({ from, to }) => `Report period: ${from} to ${to}`,
  },
  previousRange: {
    "zh-TW": ({ from, to }) => `上一期：${from} 至 ${to}`,
    "en-US": ({ from, to }) => `Previous period: ${from} to ${to}`,
  },
  scope: {
    "zh-TW": ({ value }) => `專案範圍：${value}`,
    "en-US": ({ value }) => `Project scope: ${value}`,
  },
  allProjects: {
    "zh-TW": () => "所有 tracked projects",
    "en-US": () => "All tracked projects",
  },
  timeZone: {
    "zh-TW": ({ value }) => `時區：${value}`,
    "en-US": ({ value }) => `Time zone: ${value}`,
  },
  coverageHeading: {
    "zh-TW": () => "資料範圍提醒",
    "en-US": () => "Data coverage",
  },
  currentCut: {
    "zh-TW": () => "本期符合條件的 Session 超過 200 筆，部分資料未納入報告。",
    "en-US": () => "More than 200 Sessions match this period, so the report leaves some data out.",
  },
  previousCut: {
    "zh-TW": () => "比較期間符合條件的 Session 超過 200 筆，部分資料未納入比較。",
    "en-US": () => "More than 200 Sessions match the previous period, so the comparison leaves some data out.",
  },
  listed: {
    "zh-TW": ({ shown, total }) => `Session 明細：顯示 ${shown}／共 ${total}。`,
    "en-US": ({ shown, total }) => `Session details: ${shown} of ${total} shown.`,
  },
  coverageRule: {
    "zh-TW": () =>
      "期間摘要、上一期比較、專案分布、verification 統計、趨勢與時段涵蓋整個期間；完成事項、風險、決策與來源證據只依列出的 Session 計算。",
    "en-US": () =>
      "The period summary, comparison, project distribution, verification counts, trend and time slots cover the whole period; completed work, risks, decisions and source evidence come from the listed Sessions only.",
  },
  summaryHeading: {
    "zh-TW": () => "期間摘要",
    "en-US": () => "Period summary",
  },
  comparisonHeading: {
    "zh-TW": () => "上一期比較",
    "en-US": () => "Comparison with the previous period",
  },
  metric: {
    "zh-TW": () => "指標",
    "en-US": () => "Metric",
  },
  thisPeriod: {
    "zh-TW": () => "本期",
    "en-US": () => "This period",
  },
  previousPeriod: {
    "zh-TW": () => "上一期",
    "en-US": () => "Previous period",
  },
  change: {
    "zh-TW": () => "差異",
    "en-US": () => "Change",
  },
  sessions: {
    "zh-TW": () => "Sessions",
    "en-US": () => "Sessions",
  },
  events: {
    "zh-TW": () => "Events",
    "en-US": () => "Events",
  },
  changedFiles: {
    "zh-TW": () => "Changed files",
    "en-US": () => "Changed files",
  },
  oversizedRule: {
    "zh-TW": () => "Changed files 不計入列出超過 20 個檔案的 Session，這類 Session 多半混入了無關的未提交變更。",
    "en-US": () =>
      "Changed files leaves out Sessions that list more than 20 files; most of those include unrelated uncommitted changes.",
  },
  completedHeading: {
    "zh-TW": () => "主要完成事項",
    "en-US": () => "Completed work",
  },
  noCompleted: {
    "zh-TW": () => "這段期間沒有可彙整的完成工作。",
    "en-US": () => "There is no completed work to summarize in this period.",
  },
  verificationHeading: {
    "zh-TW": () => "Verification 狀態",
    "en-US": () => "Verification status",
  },
  status: {
    "zh-TW": () => "狀態",
    "en-US": () => "Status",
  },
  count: {
    "zh-TW": () => "筆數",
    "en-US": () => "Count",
  },
  passed: {
    "zh-TW": () => "Passed",
    "en-US": () => "Passed",
  },
  passedWithGaps: {
    "zh-TW": () => "Passed（部分驗證）",
    "en-US": () => "Passed (partially verified)",
  },
  failed: {
    "zh-TW": () => "Failed",
    "en-US": () => "Failed",
  },
  notRun: {
    "zh-TW": () => "Not run",
    "en-US": () => "Not run",
  },
  notSupplied: {
    "zh-TW": () => "Not supplied",
    "en-US": () => "Not reported",
  },
  risksHeading: {
    "zh-TW": () => "風險與待確認事項",
    "en-US": () => "Risks and items to confirm",
  },
  noRisks: {
    "zh-TW": () => "目前期間沒有資料型風險。",
    "en-US": () => "No data risks in this period.",
  },
  riskSources: {
    "zh-TW": ({ count }) => `來源 Session：${count}`,
    "en-US": ({ count }) => `source Sessions: ${count}`,
  },
  decisionsHeading: {
    "zh-TW": () => "決策與 Closing",
    "en-US": () => "Decisions and closing notes",
  },
  noDecisions: {
    "zh-TW": () => "這段期間沒有決策事件。",
    "en-US": () => "No decision events in this period.",
  },
  inProgressHeading: {
    "zh-TW": () => "進行中（未計入完成）",
    "en-US": () => "In progress (not counted as completed)",
  },
  inProgressRule: {
    "zh-TW": () => "這些是尚未完成的工作記錄（verification 為 in_progress），不計入上方的完成數字。",
    "en-US": () =>
      "These work records are not finished (verification is in_progress) and are not in the completed numbers above.",
  },
  moreInProgress: {
    "zh-TW": ({ count }) => `另有 ${count} 筆未列出`,
    "en-US": ({ count }) => `${count} more not listed`,
  },
  started: {
    "zh-TW": ({ at }) => `開始 ${at}`,
    "en-US": ({ at }) => `started ${at}`,
  },
  completed: {
    "zh-TW": ({ at }) => `完成 ${at}`,
    "en-US": ({ at }) => `completed ${at}`,
  },
  updated: {
    "zh-TW": ({ at }) => `更新 ${at}`,
    "en-US": ({ at }) => `updated ${at}`,
  },
  spanningHeading: {
    "zh-TW": () => "跨期工作",
    "en-US": () => "Cross-period work",
  },
  spanningRule: {
    "zh-TW": () => "數字只計算這段期間完成的 Session；以下列出跨越期間邊界的工作，不重複計算。",
    "en-US": () =>
      "Numbers count only Sessions completed in this period; work that crosses the period boundary is listed here without double counting.",
  },
  startedEarlier: {
    "zh-TW": () => "更早開始、在這段期間完成",
    "en-US": () => "Started earlier, completed in this period",
  },
  continuedLater: {
    "zh-TW": () => "在這段期間開始、之後才完成",
    "en-US": () => "Started in this period, completed later",
  },
  updatedInPeriod: {
    "zh-TW": () => "更早完成、在這段期間修改",
    "en-US": () => "Completed earlier, edited in this period",
  },
  trendHeading: {
    "zh-TW": () => "活動趨勢",
    "en-US": () => "Activity trend",
  },
  date: {
    "zh-TW": () => "日期",
    "en-US": () => "Date",
  },
  slotsHeading: {
    "zh-TW": () => "時段分布",
    "en-US": () => "Time slots",
  },
  slot: {
    "zh-TW": () => "時段",
    "en-US": () => "Time slot",
  },
  projectsHeading: {
    "zh-TW": () => "專案分布",
    "en-US": () => "Project distribution",
  },
  noProjects: {
    "zh-TW": () => "目前期間沒有 tracked project 資料。",
    "en-US": () => "No tracked project data in this period.",
  },
  project: {
    "zh-TW": () => "專案",
    "en-US": () => "Project",
  },
  sourceSessions: {
    "zh-TW": () => "Source sessions",
    "en-US": () => "Source sessions",
  },
  evidenceHeading: {
    "zh-TW": () => "來源證據",
    "en-US": () => "Source evidence",
  },
  noEvidence: {
    "zh-TW": () => "目前期間沒有可呈現的來源證據。",
    "en-US": () => "No source evidence to show in this period.",
  },
  sourceIds: {
    "zh-TW": ({ ids }) => `來源 Session IDs：${ids.length ? ids.join(", ") : "無"}`,
    "en-US": ({ ids }) => `Source Session IDs: ${ids.length ? ids.join(", ") : "none"}`,
  },
  aside: {
    "zh-TW": ({ text }) => `（${text}）`,
    "en-US": ({ text }) => ` (${text})`,
  },
  times: {
    "zh-TW": ({ parts }) => parts.join("，"),
    "en-US": ({ parts }) => parts.join(", "),
  },
};

/** The labels of a report's edited presentation as Markdown. */
export const REPORT_PRESENTATION_TEXT = {
  "zh-TW": {
    version: "報告版本",
    calendar: "日期依",
    zoneNotRecorded: "時區未記錄",
    revision: "呈現修訂",
    hidden: "已隱藏群組（內容未包含）",
    edited: "使用者改稿",
    sources: "來源 Sessions",
    allSources: "完整原報告來源（含隱藏群組）",
    sourceNotice: "有來源在報告開始後有過變動、已作廢或無法確認，見來源清單。",
    countedNotice: "有來源在報告開始後有過變動、已作廢或無法確認：",
    workRecords: (count: number) => `根據 ${count} 筆工作記錄`,
    separator: "、",
    reasons: {
      changed: "在報告開始後有過變動",
      voided: "已作廢",
      missing: "不在這台電腦",
      untracked: "專案目前不在追蹤中",
      unknown: "無法確認有沒有變動",
    },
    sections: {
      themes: "工作主題",
      highlights: "主要成果",
      verification: "Verification",
      comparison: "期間比較",
      risks: "風險與限制",
      decisions: "決策",
      nextSteps: "狀態／未結項",
    },
  },
  "en-US": {
    version: "Report version",
    calendar: "Days of",
    zoneNotRecorded: "time zone not recorded",
    revision: "Presentation revision",
    hidden: "Hidden sections (content omitted)",
    edited: "User edited",
    sources: "Source Sessions",
    allSources: "Original report sources (including hidden sections)",
    sourceNotice: "Some sources changed after the report was started, are voided or cannot be checked; see the list.",
    countedNotice: "Some sources changed after the report was started, are voided or cannot be checked: ",
    workRecords: (count: number) => `Based on ${counted(count, "work record", "work records")}`,
    separator: ", ",
    reasons: {
      changed: "changed after the report was started",
      voided: "voided",
      missing: "not on this computer",
      untracked: "project not tracked",
      unknown: "cannot tell whether it changed",
    },
    sections: {
      themes: "Work themes",
      highlights: "Key outcomes",
      verification: "Verification",
      comparison: "Period comparison",
      risks: "Risks and limits",
      decisions: "Decisions",
      nextSteps: "Status / open items",
    },
  },
} satisfies Record<DisplayLanguage, unknown>;

/** Whether a copied report names its sources by id (`list`) or says only how many there are (`count`). */
export type ReportSourceForm = "count" | "list";

interface ReportWorksWording {
  did: string;
  stands: string;
  more: (count: number) => string;
  decisions: string;
  decisionsAcross: string;
  since: string;
  otherWork: string;
  left: string;
  leftRule: string;
  uncertain: string;
  notChecked: string;
  stillOpen: string;
  earlierGaps: string;
  openItems: (count: number) => string;
  status: Record<SessionVerificationFilter, string>;
  done: Record<SessionVerificationFilter, string>;
  unfinished: Record<SessionVerificationFilter, string>;
  state: Record<Extract<ReportWorkState, "in_progress" | "failed" | "unknown">, string>;
  failureLeft: (last: SessionVerificationFilter, count: number) => string;
  unread: string;
  continuedIn: (title: string) => string;
  then: (status: string, now: string) => string;
  before: (status: string, now: string) => string;
  after: (title: string, state: string) => string;
  later: (title: string, state: string) => string;
  changedSince: string;
  unknownSince: string;
  voided: (count: number) => string;
  unreadable: (count: number) => string;
  projectMore: (project: string, count: number, unfinished: number) => string;
  running: (count: number) => string;
  moreWorks: (count: number) => string;
  lastTouched: string;
  files: (total: number) => string;
  moreItems: (count: number) => string;
  statusAsOf: (time: string) => string;
  adjusted: (count: number) => string;
  sourceChanges: string;
  noProject: string;
  colon: string;
  list: string;
  clauses: string;
  aside: (text: string) => string;
}

const ZH_LAST: Record<SessionVerificationFilter, string> = {
  passed: "通過",
  partial: "通過（有沒驗到的）",
  failed: "驗證失敗",
  in_progress: "還在進行",
  not_run: "沒有驗證",
  not_supplied: "沒有驗證",
};
const EN_LAST: Record<SessionVerificationFilter, string> = {
  passed: "passed",
  partial: "passed with gaps",
  failed: "failed",
  in_progress: "is still in progress",
  not_run: "was not verified",
  not_supplied: "was not verified",
};

/** Every fixed word of a report written by work, with the punctuation that puts a line together. */
export const REPORT_WORKS_TEXT: Record<DisplayLanguage, ReportWorksWording> = {
  "zh-TW": {
    did: "做了什麼",
    stands: "停在哪",
    more: (count) => `另有 ${count} 件，見下面。`,
    decisions: "這期間的決定",
    decisionsAcross: "跨工作的決定",
    since: "報告之後才發生的",
    otherWork: "其他",
    left: "當時留下、之後沒看到有人處理的",
    leftRule: "只看工作記錄判斷；沒記錄的不會出現在這裡。",
    uncertain: "不確定的事",
    notChecked: "沒驗到的：",
    stillOpen: "還沒做的：",
    earlierGaps: "較早的紀錄寫過沒驗到、之後沒再提：",
    openItems: (count) => `${count} 項待辦沒關`,
    status: {
      passed: "通過",
      partial: "通過，有沒驗到的",
      failed: "驗證失敗",
      in_progress: "還在進行",
      not_run: "沒有驗證",
      not_supplied: "沒有驗證",
    },
    done: {
      passed: "完成",
      partial: "完成，有沒驗到的",
      failed: "",
      in_progress: "",
      not_run: "完成，沒有驗證",
      not_supplied: "完成，沒有驗證",
    },
    unfinished: {
      passed: "還沒接完",
      partial: "還沒接完，有沒驗到的",
      failed: "",
      in_progress: "",
      not_run: "還沒接完，沒有驗證",
      not_supplied: "還沒接完，沒有驗證",
    },
    state: { in_progress: "還在進行", failed: "最後一次驗證沒通過", unknown: "無法確認現況" },
    failureLeft: (last, count) => `最後一次${ZH_LAST[last]}，但之前有 ${count} 筆沒通過，沒看到後來怎麼處理`,
    unread: "後續連結太多，沒有讀完",
    continuedIn: (title) => `之後接到「${title}」`,
    then: (status, now) => `當時：${status} → ${now}`,
    before: (status, now) => `引用的紀錄：${status}；${now}`,
    after: (title, state) => `之後「${title}」：${state}`,
    later: (title, state) => `另一筆「${title}」：${state}`,
    changedSince: "報告後改過",
    unknownSince: "無法確認哪些是報告之後才發生的。",
    voided: (count) => `另有 ${count} 筆已作廢，不列。`,
    unreadable: (count) => `另有 ${count} 筆不在這台電腦，或專案目前不在追蹤中。`,
    projectMore: (project, count, unfinished) =>
      `${project}：另有 ${count} 筆${unfinished ? `，其中 ${unfinished} 筆還沒完成` : ""}`,
    running: (count) => `現在還在進行的 ${count} 件：`,
    moreWorks: (count) => `另有 ${count} 件`,
    lastTouched: "最後停在",
    files: (total) => `等 ${total} 個檔案`,
    moreItems: (count) => `另有 ${count} 項`,
    statusAsOf: (time) => `狀態以 ${time} 的記錄為準`,
    adjusted: (count) => `版面調整第 ${count} 次`,
    sourceChanges: "來源的變動",
    noProject: "無法確認專案",
    colon: "：",
    list: "、",
    clauses: "；",
    aside: (text) => `（${text}）`,
  },
  "en-US": {
    did: "What was done",
    stands: "Where it stands",
    more: (count) => `${count} more below.`,
    decisions: "Decisions",
    decisionsAcross: "Decisions that cross works",
    since: "Since this report",
    otherWork: "Other work",
    left: "Left open, and not picked up since",
    leftRule: "This goes by the work records only; what was not recorded is not here.",
    uncertain: "Still uncertain",
    notChecked: "Not checked: ",
    stillOpen: "Still to do: ",
    earlierGaps: "An earlier record left this unchecked and nothing later mentions it: ",
    openItems: (count) => counted(count, "open item", "open items"),
    status: {
      passed: "passed",
      partial: "passed with gaps",
      failed: "failed verification",
      in_progress: "in progress",
      not_run: "not verified",
      not_supplied: "not verified",
    },
    done: {
      passed: "Done",
      partial: "Done, with gaps",
      failed: "",
      in_progress: "",
      not_run: "Done, but not verified",
      not_supplied: "Done, but not verified",
    },
    unfinished: {
      passed: "Not finished",
      partial: "Not finished, with gaps",
      failed: "",
      in_progress: "",
      not_run: "Not finished, and not verified",
      not_supplied: "Not finished, and not verified",
    },
    state: {
      in_progress: "In progress",
      failed: "The last check did not pass",
      unknown: "Can't tell where it stands",
    },
    failureLeft: (last, count) =>
      `The last run ${EN_LAST[last]}, but ${count === 1 ? "1 earlier record did not pass and nothing later picks it up" : `${count} earlier records did not pass and nothing later picks them up`}`,
    unread: "there are too many later links to read them all",
    continuedIn: (title) => `carried on in “${title}”`,
    then: (status, now) => `Then: ${status} → ${now}`,
    before: (status, now) => `Cited record: ${status}; ${now}`,
    after: (title, state) => `since “${title}”: ${state}`,
    later: (title, state) => `another record “${title}”: ${state}`,
    changedSince: "changed since the report",
    unknownSince: "Can't tell what happened after this report.",
    voided: (count) => `${counted(count, "voided record", "voided records")} not listed.`,
    unreadable: (count) =>
      `${counted(count, "record is", "records are")} not on this computer or in a project that is not tracked now.`,
    projectMore: (project, count, unfinished) =>
      `${project}: ${count} more${unfinished ? `, ${unfinished} unfinished` : ""}`,
    running: (count) => `Still in progress now (${count}): `,
    moreWorks: (count) => `${count} more`,
    lastTouched: "Last touched",
    files: (total) => `and more (${total} files in all)`,
    moreItems: (count) => `${count} more`,
    statusAsOf: (time) => `status as of ${time}`,
    adjusted: (count) => `layout adjusted ${count === 1 ? "once" : `${count} times`}`,
    sourceChanges: "Source changes",
    noProject: "Project unknown",
    colon: ": ",
    list: ", ",
    clauses: "; ",
    aside: (text) => ` (${text})`,
  },
};

/** Every place a copied report names its sources by id goes through here, so leaving the ids out is one change. */
export function sourceIdLines(
  ids: readonly string[],
  lines: (ids: readonly string[]) => string[],
  form: ReportSourceForm = "list",
): string[] {
  return form === "list" ? lines(ids) : [];
}
