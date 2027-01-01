import {
  REPORT_WORKS_TEXT,
  projectReportSummary,
  reportMarkdownText,
  type ReportPresentation,
  type ReportSummary,
} from "@work-intelligence/core";

import { REPORT_PRESENTATION_TEXT, reportSourceReasonCounts, unreadableReportLines } from "./report-summary-text.js";
import { reportWorksMarkdown } from "./report-works-export.js";

export function reportPresentationMarkdown(
  summary: ReportSummary,
  presentation: ReportPresentation,
  locale: "zh-TW" | "en-US",
): string {
  const { works } = presentation;
  if (works) return reportWorksMarkdown({ summary, presentation, facts: works, locale });
  const l = REPORT_PRESENTATION_TEXT[locale],
    text = reportMarkdownText;
  const lines = [
    `# ${text(summary.title)}`,
    "",
    `${text(summary.range.from)} — ${text(summary.range.to)} · ${
      summary.timeZone === undefined ? l.zoneNotRecorded : `${l.calendar} ${text(summary.timeZone)}`
    }`,
    "",
    [
      `${l.version}: ${text(summary.id)}`,
      `${l.revision}: ${presentation.revision}`,
      ...(summary.unreadable?.includes("sourceSessionIds")
        ? []
        : [REPORT_WORKS_TEXT[locale].workRecords(summary.sourceSessionIds.length)]),
    ].join(" · "),
    "",
    text(summary.executiveSummary),
    ...unreadableReportLines(summary, presentation, l),
  ];
  const changed = reportSourceReasonCounts(presentation.sources, l.reasons);
  if (changed.length) lines.push("", l.sourceNotice + changed.join(l.separator));
  if (presentation.state.hidden.length)
    lines.push("", `${l.hidden}: ${presentation.state.hidden.map((key) => l.sections[key]).join(", ")}`);
  for (const section of projectReportSummary(summary, presentation.state)) {
    lines.push("", `## ${l.sections[section.key]}`);
    for (const block of section.blocks)
      lines.push("", `### ${text(block.title)}${block.edited ? ` (${l.edited})` : ""}`, "", text(block.detail));
  }
  return [...lines, ""].join("\n");
}
