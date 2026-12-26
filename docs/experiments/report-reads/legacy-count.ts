import { projectReportSummary, reportMarkdownText, type ReportPresentation, type ReportSummary } from "../../../packages/core/src/index.js";
import { REPORT_PRESENTATION_TEXT } from "../../../packages/storage/src/report-summary-text.js";
const COUNT = { "zh-TW": { foot: (n: number) => `根據 ${n} 筆工作記錄`, notice: "有來源在報告開始後有過變動、已作廢或無法確認：" }, "en-US": { foot: (n: number) => `Based on ${n} work records`, notice: "Some sources changed after the report was started, are voided or cannot be checked: " } };
/** reportPresentationMarkdown with `sources`: "list" is the text of today, byte for byte. */
export function legacyMarkdown(summary: ReportSummary, presentation: ReportPresentation, locale: "zh-TW" | "en-US", sources: "count" | "list"): string {
  const l = REPORT_PRESENTATION_TEXT[locale], c = COUNT[locale], text = reportMarkdownText, list = sources === "list";
  const out = [`# ${text(summary.title)}`, "", `${text(summary.range.from)} — ${text(summary.range.to)} · ${summary.timeZone === undefined ? l.zoneNotRecorded : `${l.calendar} ${text(summary.timeZone)}`}`, "",
    `${l.version}: ${text(summary.id)} · ${l.revision}: ${presentation.revision}${list ? "" : ` · ${c.foot(summary.sourceSessionIds.length)}`}`, "", text(summary.executiveSummary)];
  const reasons = new Map(presentation.sources.map(({ sessionId, reason }) => [sessionId, l.reasons[reason]]));
  const counts = new Map<string, number>(); for (const reason of reasons.values()) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  if (reasons.size) out.push("", list ? l.sourceNotice : c.notice + [...counts].map(([r, n]) => `${r} ${n}`).join(locale === "zh-TW" ? "、" : ", "));
  if (presentation.state.hidden.length) out.push("", `${l.hidden}: ${presentation.state.hidden.map((key) => l.sections[key]).join(", ")}`);
  for (const section of projectReportSummary(summary, presentation.state)) {
    out.push("", `## ${l.sections[section.key]}`);
    for (const block of section.blocks) out.push("", `### ${text(block.title)}${block.edited ? ` (${l.edited})` : ""}`, "", text(block.detail), ...(list ? ["", `${l.sources}: ${block.sourceSessionIds.map(text).join(", ")}`] : []));
  }
  out.push("", ...(list ? [`## ${l.allSources}`, ...summary.sourceSessionIds.map((id) => `- ${text(id)}${reasons.has(id) ? ` — ${reasons.get(id)}` : ""}`), ""] : []));
  return out.join("\n");
}
