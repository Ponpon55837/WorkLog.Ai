import {
  REPORT_WORKS_TEXT,
  projectReportSummary,
  reportMarkdownText,
  type ReportPresentation,
  type ReportSummary,
} from "@work-intelligence/core";

import { REPORT_PRESENTATION_TEXT, sourceIdLines, type ReportSourceForm } from "./report-summary-text.js";
import { reportWorksMarkdown } from "./report-works-export.js";

export function reportPresentationMarkdown(
  summary: ReportSummary,
  presentation: ReportPresentation,
  locale: "zh-TW" | "en-US",
  form: ReportSourceForm = "list",
): string {
  const { works } = presentation;
  if (works) return reportWorksMarkdown({ summary, presentation, facts: works, locale, form });
  const l = REPORT_PRESENTATION_TEXT[locale],
    text = reportMarkdownText;
  const lines = [
    `# ${text(summary.title)}`,
    "",
    `${text(summary.range.from)} — ${text(summary.range.to)} · ${
      summary.timeZone === undefined ? l.zoneNotRecorded : `${l.calendar} ${text(summary.timeZone)}`
    }`,
    "",
    `${l.version}: ${text(summary.id)} · ${l.revision}: ${presentation.revision}${
      form === "count" ? ` · ${REPORT_WORKS_TEXT[locale].workRecords(summary.sourceSessionIds.length)}` : ""
    }`,
    "",
    text(summary.executiveSummary),
  ];
  const reasons = new Map(presentation.sources.map(({ sessionId, reason }) => [sessionId, l.reasons[reason]]));
  if (reasons.size) {
    const counts = new Map<string, number>();
    for (const reason of reasons.values()) counts.set(reason, (counts.get(reason) ?? 0) + 1);
    lines.push(
      "",
      form === "list"
        ? l.sourceNotice
        : l.countedNotice + [...counts].map(([reason, count]) => `${reason} ${count}`).join(l.separator),
    );
  }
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
        // A block that cites nothing has no line for it.
        ...(block.sourceSessionIds.length
          ? sourceIdLines(block.sourceSessionIds, (ids) => ["", `${l.sources}: ${ids.map(text).join(", ")}`], form)
          : []),
      );
  }
  lines.push(
    "",
    ...sourceIdLines(
      summary.sourceSessionIds,
      (ids) => [
        `## ${l.allSources}`,
        ...ids.map((id) => `- ${text(id)}${reasons.has(id) ? ` — ${reasons.get(id)}` : ""}`),
        "",
      ],
      form,
    ),
  );
  return lines.join("\n");
}
