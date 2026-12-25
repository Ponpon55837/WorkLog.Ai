// The proposed table: every fixed text of the basic report, one entry per language, beside each other. In the product
// it joins REPORT_SUMMARY_TEXT, whose type (`Record<DisplayLanguage, …>` per key) refuses a missing language.
const counted = (count, one, many) => `${count} ${count === 1 ? one : many}`;
const both = (text) => ({ "zh-TW": text, "en-US": text });

export const TEXT = {
  title: { "zh-TW": () => "Work Intelligence 工作報告", "en-US": () => "Work Intelligence work report" },
  period: {
    "zh-TW": ({ period }) =>
      ({ day: "日報", week: "週報", month: "月報", quarter: "季報", year: "年報", custom: "自訂期間" })[period],
    "en-US": ({ period }) =>
      ({ day: "Daily", week: "Weekly", month: "Monthly", quarter: "Quarterly", year: "Yearly", custom: "Custom period" })[
        period
      ],
  },
  reportType: { "zh-TW": ({ value }) => `報告類型：${value}`, "en-US": ({ value }) => `Report type: ${value}` },
  range: {
    "zh-TW": ({ from, to }) => `報告區間：${from} 至 ${to}`,
    "en-US": ({ from, to }) => `Report period: ${from} to ${to}`,
  },
  previousRange: {
    "zh-TW": ({ from, to }) => `上一期：${from} 至 ${to}`,
    "en-US": ({ from, to }) => `Previous period: ${from} to ${to}`,
  },
  scope: { "zh-TW": ({ value }) => `專案範圍：${value}`, "en-US": ({ value }) => `Project scope: ${value}` },
  allProjects: { "zh-TW": () => "所有 tracked projects", "en-US": () => "All tracked projects" },
  timeZone: { "zh-TW": ({ value }) => `時區：${value}`, "en-US": ({ value }) => `Time zone: ${value}` },

  coverageHeading: { "zh-TW": () => "資料範圍提醒", "en-US": () => "Data coverage" },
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

  summaryHeading: { "zh-TW": () => "期間摘要", "en-US": () => "Period summary" },
  comparisonHeading: { "zh-TW": () => "上一期比較", "en-US": () => "Comparison with the previous period" },
  comparisonColumns: {
    "zh-TW": () => ["指標", "本期", "上一期", "差異"],
    "en-US": () => ["Metric", "This period", "Previous period", "Change"],
  },
  sessions: both(() => "Sessions"),
  events: both(() => "Events"),
  changedFiles: both(() => "Changed files"),
  oversizedRule: {
    "zh-TW": () => "Changed files 不計入列出超過 20 個檔案的 Session，這類 Session 多半混入了無關的未提交變更。",
    "en-US": () =>
      "Changed files leaves out Sessions that list more than 20 files; most of those include unrelated uncommitted changes.",
  },

  completedHeading: { "zh-TW": () => "主要完成事項", "en-US": () => "Completed work" },
  noCompleted: {
    "zh-TW": () => "這段期間沒有可彙整的完成工作。",
    "en-US": () => "There is no completed work to summarize in this period.",
  },

  verificationHeading: { "zh-TW": () => "Verification 狀態", "en-US": () => "Verification status" },
  verificationColumns: { "zh-TW": () => ["狀態", "筆數"], "en-US": () => ["Status", "Count"] },
  passed: both(() => "Passed"),
  passedWithGaps: { "zh-TW": () => "Passed（部分驗證）", "en-US": () => "Passed (partially verified)" },
  failed: both(() => "Failed"),
  notRun: both(() => "Not run"),
  notSupplied: { "zh-TW": () => "Not supplied", "en-US": () => "Not reported" },

  risksHeading: { "zh-TW": () => "風險與待確認事項", "en-US": () => "Risks and items to confirm" },
  noRisks: { "zh-TW": () => "目前期間沒有資料型風險。", "en-US": () => "No data risks in this period." },
  riskSources: {
    "zh-TW": ({ count }) => `來源 Session：${count}`,
    "en-US": ({ count }) => `source Sessions: ${count}`,
  },

  decisionsHeading: { "zh-TW": () => "決策與 Closing", "en-US": () => "Decisions and closing notes" },
  noDecisions: { "zh-TW": () => "這段期間沒有決策事件。", "en-US": () => "No decision events in this period." },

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
  started: { "zh-TW": ({ at }) => `開始 ${at}`, "en-US": ({ at }) => `started ${at}` },
  completed: { "zh-TW": ({ at }) => `完成 ${at}`, "en-US": ({ at }) => `completed ${at}` },
  updated: { "zh-TW": ({ at }) => `更新 ${at}`, "en-US": ({ at }) => `updated ${at}` },

  spanningHeading: { "zh-TW": () => "跨期工作", "en-US": () => "Cross-period work" },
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

  trendHeading: { "zh-TW": () => "活動趨勢", "en-US": () => "Activity trend" },
  date: { "zh-TW": () => "日期", "en-US": () => "Date" },
  slotsHeading: { "zh-TW": () => "時段分布", "en-US": () => "Time slots" },
  slot: { "zh-TW": () => "時段", "en-US": () => "Time slot" },
  projectsHeading: { "zh-TW": () => "專案分布", "en-US": () => "Project distribution" },
  noProjects: {
    "zh-TW": () => "目前期間沒有 tracked project 資料。",
    "en-US": () => "No tracked project data in this period.",
  },
  project: { "zh-TW": () => "專案", "en-US": () => "Project" },
  sourceSessions: both(() => "Source sessions"),
  evidenceHeading: { "zh-TW": () => "來源證據", "en-US": () => "Source evidence" },
  noEvidence: {
    "zh-TW": () => "目前期間沒有可呈現的來源證據。",
    "en-US": () => "No source evidence to show in this period.",
  },
  sourceIds: {
    "zh-TW": ({ ids }) => `來源 Session IDs：${ids.length ? ids.join(", ") : "無"}`,
    "en-US": ({ ids }) => `Source Session IDs: ${ids.length ? ids.join(", ") : "none"}`,
  },

  // How a line is put together, so no renderer line writes a bracket or a comma of its own.
  aside: { "zh-TW": ({ text }) => `（${text}）`, "en-US": ({ text }) => ` (${text})` },
  times: { "zh-TW": ({ parts }) => parts.join("，"), "en-US": ({ parts }) => parts.join(", ") },
};

/** A data risk is a code and the Sessions it names; its count is their number. */
export const RISK_TEXT = {
  not_supplied: {
    kind: "verification",
    "zh-TW": (n) => [
      "Verification 尚未回報",
      `${n} 個 Session 沒有結構化 verification；不能只根據文件內容推測結果。`,
    ],
    "en-US": (n) => [
      "Verification not reported",
      `${counted(n, "Session has", "Sessions have")} no structured verification; do not guess the result from what a document says.`,
    ],
  },
  not_run: {
    kind: "verification",
    "zh-TW": (n) => [
      "Verification 明確標示未執行",
      `${n} 個 Session 由 Agent 明確回報 verification 尚未執行；Agent 應再確認是否能補回 passed 或 failed。`,
    ],
    "en-US": (n) => [
      "Verification marked as not run",
      `The Agent reported that verification was not run for ${counted(n, "Session", "Sessions")}; it should check whether passed or failed can be filled in.`,
    ],
  },
  failed: {
    kind: "verification",
    "zh-TW": (n) => ["Verification 失敗", `${n} 個 Session 回報 failed，請回到來源工作檢查驗證事件。`],
    "en-US": (n) => [
      "Verification failed",
      `${counted(n, "Session", "Sessions")} reported failed; check the verification events in the source work.`,
    ],
  },
  gaps: {
    kind: "verification",
    "zh-TW": (n) => [
      "Verification 部分驗證",
      `${n} 個 Session 回報 passed，但列出未驗證的範圍（verification.gaps）；這是當時的涵蓋範圍，之後可能已由其他 Session 補驗。`,
    ],
    "en-US": (n) => [
      "Verification partially done",
      `${counted(n, "Session", "Sessions")} reported passed but listed what was not verified (verification.gaps); that was the coverage at the time, and a later Session may have verified it.`,
    ],
  },
  no_handoff: {
    kind: "metadata",
    "zh-TW": (n) => ["Handoff snapshot 未保存", `${n} 個 Session 沒有可追溯的 raw handoff snapshot。`],
    "en-US": (n) => [
      "Handoff snapshot not saved",
      `${counted(n, "Session has", "Sessions have")} no raw handoff snapshot to trace back to.`,
    ],
  },
  no_files: {
    kind: "metadata",
    "zh-TW": (n) => [
      "變更檔案 metadata 未提供",
      `${n} 個 Session 沒有 changed files metadata；請由 Agent 檢查工作樹後補回，這不代表工作沒有完成。`,
    ],
    "en-US": (n) => [
      "Changed files metadata not supplied",
      `${counted(n, "Session has", "Sessions have")} no changed files metadata; the Agent should check the working tree and fill it in. This does not mean the work is unfinished.`,
    ],
  },
};

const STATUS = {
  "zh-TW": { passed: "Passed", failed: "Failed", in_progress: "進行中", not_run: "未執行" },
  "en-US": { passed: "Passed", failed: "Failed", in_progress: "In progress", not_run: "Not run" },
};

/** The fixed label and detail of a Session's evidence; `event` and `attached` hold no fixed text that differs. */
export const EVIDENCE_TEXT = {
  handoff: {
    "zh-TW": () => ["Handoff snapshot", "Closing handoff 已保存為 raw snapshot。"],
    "en-US": () => ["Handoff snapshot", "The closing handoff is saved as a raw snapshot."],
  },
  verification: {
    "zh-TW": ({ verification: v }) => [
      `Verification ${STATUS["zh-TW"][v.status]}`,
      [v.summary ?? "Agent 提供了 verification 狀態。", ...(v.gaps?.length ? [`未驗證範圍 ${v.gaps.length} 項。`] : [])].join(
        " ",
      ),
    ],
    "en-US": ({ verification: v }) => [
      `Verification: ${STATUS["en-US"][v.status]}`,
      [
        v.summary ?? "The Agent gave a verification status.",
        ...(v.gaps?.length ? [`${counted(v.gaps.length, "item", "items")} not verified.`] : []),
      ].join(" "),
    ],
  },
  "changed-files": {
    "zh-TW": ({ changedFiles }) => [
      "Changed files metadata",
      `記錄 ${changedFiles.length} 個檔案變更；不等同 Git commit。`,
    ],
    "en-US": ({ changedFiles }) => [
      "Changed files metadata",
      `${counted(changedFiles.length, "file change", "file changes")} recorded; not the same as a Git commit.`,
    ],
  },
};
