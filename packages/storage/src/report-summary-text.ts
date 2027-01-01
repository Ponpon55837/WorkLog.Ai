import {
  counted,
  type ReportInsightKind,
  type ReportPresentation,
  type ReportRiskCode,
  type ReportSourceNotice,
  type ReportSummary,
  type SessionDecisionOrigin,
  type SessionDecisionReviewStatus,
  type VerificationSummary,
  type WorkSessionRecord,
  type WorkReport,
} from "@work-intelligence/core";

import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";

interface SummaryParams {
  from: string;
  to: string;
}

interface Params {
  projectScope: { name: string };
  trackedScope: { projects: number };
  oversizedNote: { sessions: number; limit: number };
  unreadableNote: { sessions: number };
  summary: SummaryParams & { scope: string; sessions: number; events: number; changedFiles: number; note: string };
  emptySummary: SummaryParams;
  inProgressNote: { sessions: number };
  evidenceFilterNote: { kind: boolean; keyword: boolean; count: number };
}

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
  unreadableVerification: void;
  risksHeading: void;
  noRisks: void;
  riskSources: { count: number };
  decisionsHeading: void;
  noDecisions: void;
  decisionOrigin: { origin: SessionDecisionOrigin };
  decisionReview: { status: SessionDecisionReviewStatus };
  notesHeading: void;
  noNotes: void;
  inProgressHeading: void;
  inProgressRule: void;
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
  evidenceHeading: void;
  noEvidence: void;
  aside: { text: string };
  times: { parts: readonly string[] };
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
    "en-US": ({ projects }) => counted(projects, "project being recorded", "projects being recorded"),
  },
  oversizedNote: {
    "zh-TW": ({ sessions, limit }) => `（另有 ${sessions} 個 Session 列出超過 ${limit} 個檔案，未計入）`,
    "en-US": ({ sessions, limit }) =>
      ` (${counted(sessions, "more Session lists", "more Sessions list")} over ${limit} files and ${sessions === 1 ? "is" : "are"} not counted)`,
  },
  unreadableNote: {
    "zh-TW": ({ sessions }) => `（另有 ${sessions} 個 Session 的檔案清單讀不懂，未計入）`,
    "en-US": ({ sessions }) =>
      ` (the file list of ${counted(sessions, "more Session", "more Sessions")} cannot be read and is not counted)`,
  },
  summary: {
    "zh-TW": ({ from, to, scope, sessions, events, changedFiles, note }) =>
      `${from} 至 ${to}，${scope}完成 ${sessions} 個 Session，留下 ${events} 個事件與 ${changedFiles} 筆檔案變更${note}。`,
    "en-US": ({ from, to, scope, sessions, events, changedFiles, note }) =>
      `From ${from} to ${to}, ${scope} completed ${counted(sessions, "Session", "Sessions")}, leaving ${counted(events, "event", "events")} and ${counted(changedFiles, "file change", "file changes")}${note}.`,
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

/** `count`: every Session of the period the risk holds for. */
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
          label: "沒有記錄變更的檔案",
          detail: `${count} 個 Session 沒有記錄變更的檔案；請由 Agent 檢查工作樹後補回，這不代表工作沒有完成。`,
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
    label: `常改的檔案：${path}`,
    detail:
      `本期 ${sessions} 筆 Session 修改` +
      (failed > 0 ? `，其中 ${failed} 筆驗證失敗` : "") +
      (notRun > 0 ? `，${notRun} 筆未執行驗證` : "") +
      "。",
  }),
  "en-US": ({ path, sessions, failed, notRun }) => ({
    label: `Often changed file: ${path}`,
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
  changedFiles: Worded<Pick<WorkSessionRecord, "changedFiles" | "unreadable">>;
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
    "zh-TW": ({ changedFiles: { length: count }, unreadable }) => ({
      label: "變更的檔案",
      detail: `記錄 ${count} 個檔案變更${unreadable?.includes("changedFiles") ? "，清單另有讀不懂的內容" : ""}；不等同 Git commit。`,
    }),
    "en-US": ({ changedFiles: { length: count }, unreadable }) => ({
      label: "Changed files metadata",
      detail: `${counted(count, "file change", "file changes")} recorded${unreadable?.includes("changedFiles") ? ", and a part of the list that cannot be read" : ""}; not the same as a Git commit.`,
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
    "zh-TW": () => "所有記錄中的專案",
    "en-US": () => "All projects being recorded",
  },
  timeZone: {
    "zh-TW": ({ value }) => `時區：${value}`,
    "en-US": ({ value }) => `Time zone: ${value}`,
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
  unreadableVerification: {
    "zh-TW": () => "讀不懂（沒有算進上面任何一列）",
    "en-US": () => "Cannot be read (in no row above)",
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
    "zh-TW": () => "決策",
    "en-US": () => "Decisions",
  },
  noDecisions: {
    "zh-TW": () => "這段期間沒有決策。",
    "en-US": () => "No decisions in this period.",
  },
  decisionOrigin: {
    "zh-TW": ({ origin }) =>
      ({ user_requested: "使用者要求", agent_autonomous: "Agent 建議", unspecified: "沒寫是誰提的" })[origin],
    "en-US": ({ origin }) =>
      ({ user_requested: "user asked", agent_autonomous: "Agent suggested", unspecified: "origin not recorded" })[
        origin
      ],
  },
  decisionReview: {
    "zh-TW": ({ status }) =>
      ({ pending: "待確認", confirmed: "已確認", rejected: "已推翻", promoted: "已轉為 Knowledge" })[status],
    "en-US": ({ status }) =>
      ({ pending: "unconfirmed", confirmed: "confirmed", rejected: "overturned", promoted: "saved as Knowledge" })[
        status
      ],
  },
  notesHeading: {
    "zh-TW": () => "工作結語與備註",
    "en-US": () => "Closing notes",
  },
  noNotes: {
    "zh-TW": () => "這段期間沒有結語與備註。",
    "en-US": () => "No closing notes in this period.",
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
    "zh-TW": () => "目前期間沒有記錄中專案的資料。",
    "en-US": () => "No data from projects being recorded in this period.",
  },
  project: {
    "zh-TW": () => "專案",
    "en-US": () => "Project",
  },
  evidenceHeading: {
    "zh-TW": () => "來源證據",
    "en-US": () => "Source evidence",
  },
  noEvidence: {
    "zh-TW": () => "目前期間沒有可呈現的來源證據。",
    "en-US": () => "No source evidence to show in this period.",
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
    sourceNotice: "有來源在報告開始後有過變動、已作廢或無法確認：",
    unreadable: (names: string) => `存著的資料有一部分已經損壞，讀不出來：${names}。這不代表原本沒有內容。`,
    unreadableParts: {
      sourceSessionIds: "來源清單",
      sources: "來源清單",
      state: "你對這份報告的調整",
      works: "依工作整理的內容",
    },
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
    sourceNotice: "Some sources changed after the report was started, are voided or cannot be checked: ",
    unreadable: (names: string) =>
      `Part of what is stored is damaged and cannot be read: ${names}. That does not mean there was nothing.`,
    unreadableParts: {
      sourceSessionIds: "list of sources",
      sources: "list of sources",
      state: "your changes to this report",
      works: "text arranged by work",
    },
    separator: ", ",
    reasons: {
      changed: "changed after the report was started",
      voided: "voided",
      missing: "not on this computer",
      untracked: "project not recording",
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

/** How many of a report's sources each reason holds for, in words: a copy names no source by its id. */
export function reportSourceReasonCounts(
  notices: readonly ReportSourceNotice[],
  words: Record<ReportSourceNotice["reason"], string>,
): string[] {
  const counts = new Map<string, number>();
  for (const { reason } of notices) counts.set(words[reason], (counts.get(words[reason]) ?? 0) + 1);
  return [...counts].map(([reason, count]) => `${reason} ${count}`);
}

/** The lines that name the parts of a stored report nobody can read; none when all can be read. */
export function unreadableReportLines(
  summary: Pick<ReportSummary, "unreadable">,
  presentation: Pick<ReportPresentation, "unreadable">,
  l: (typeof REPORT_PRESENTATION_TEXT)[DisplayLanguage],
): string[] {
  const parts = [...(summary.unreadable ?? []), ...(presentation.unreadable ?? [])];
  if (parts.length === 0) return [];
  const names = { ...l.sections, ...l.unreadableParts };
  return ["", l.unreadable([...new Set(parts.map((part) => names[part]))].join(l.separator))];
}
