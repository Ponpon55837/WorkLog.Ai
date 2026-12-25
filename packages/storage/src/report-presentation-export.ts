import { projectReportSummary, type ReportPresentation, type ReportSummary } from "@work-intelligence/core";

import { REPORT_PRESENTATION_TEXT, sourceIdLines } from "./report-summary-text.js";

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
  const l = REPORT_PRESENTATION_TEXT[locale],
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
        ...sourceIdLines(block.sourceSessionIds, (ids) => [`${l.sources}: ${ids.map(text).join(", ")}`]),
      );
  }
  lines.push(
    "",
    ...sourceIdLines(summary.sourceSessionIds, (ids) => [
      `## ${l.allSources}`,
      ...ids.map((id) => `- ${text(id)}${reasons.has(id) ? ` — ${reasons.get(id)}` : ""}`),
      "",
    ]),
  );
  return lines.join("\n");
}
