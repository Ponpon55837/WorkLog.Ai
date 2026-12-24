import { projectReportSummary, type ReportPresentation, type ReportSummary } from "@work-intelligence/core";

const labels = {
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
};

export function reportMarkdownText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/[\\`*_{}[\]()#+!|]/g, "\\$&")
    .replace(/(^|\n)([-=~])/g, "$1\\$2");
}

export function reportPresentationMarkdown(
  summary: ReportSummary,
  presentation: ReportPresentation,
  locale: "zh-TW" | "en-US",
): string {
  const l = labels[locale],
    text = reportMarkdownText;
  const lines = [
    `# ${text(summary.title)}`,
    "",
    `${text(summary.range.from)} — ${text(summary.range.to)} · ${
      summary.timeZone === undefined ? l.zoneNotRecorded : `${l.calendar} ${text(summary.timeZone)}`
    }`,
    "",
    `${l.version}: ${text(summary.id)} · ${l.revision}: ${presentation.revision}`,
    "",
    text(summary.executiveSummary),
  ];
  const reasons = new Map(presentation.sources.map(({ sessionId, reason }) => [sessionId, l.reasons[reason]]));
  if (reasons.size) lines.push("", l.sourceNotice);
  if (presentation.state.hidden.length)
    lines.push("", `${l.hidden}: ${presentation.state.hidden.map((key) => l.sections[key]).join(", ")}`);
  for (const section of projectReportSummary(summary, presentation.state)) {
    lines.push("", `## ${l.sections[section.key]}`);
    for (const block of section.blocks)
      lines.push(
        "",
        `### ${text(block.title)}${block.edited ? ` (${l.edited})` : ""}`,
        "",
        text(block.detail),
        "",
        `${l.sources}: ${block.sourceSessionIds.map(text).join(", ")}`,
      );
  }
  lines.push(
    "",
    `## ${l.allSources}`,
    ...summary.sourceSessionIds.map((id) => `- ${text(id)}${reasons.has(id) ? ` — ${reasons.get(id)}` : ""}`),
    "",
  );
  return lines.join("\n");
}
