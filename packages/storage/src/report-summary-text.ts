import type { ReportInsightKind, VerificationSummary } from "@work-intelligence/core";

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
