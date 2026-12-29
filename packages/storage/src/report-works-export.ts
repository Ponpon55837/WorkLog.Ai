import {
  reportDecisionsAcross,
  reportLaterAbout,
  reportLaterRecords,
  reportMarkdownText,
  reportOtherAbout,
  reportStatusAsOf,
  reportTopDecisions,
  reportTopWorks,
  reportUnlistedSources,
  reportWorkDecisions,
  reportWorkGroups,
  reportWorkLabel,
  reportWorkStands,
  reportWorksReading,
  type ProjectedReportSection,
  type ReportLocale,
  type ReportPresentation,
  type ReportSummary,
  type ReportWork,
  type ReportWorkEntry,
  type ReportWorks,
  type ReportWorksReading,
} from "@work-intelligence/core";

import { REPORT_PRESENTATION_TEXT, type ReportSourceForm } from "./report-summary-text.js";

/** The paragraphs a report gives its works; the rest are a line each among the other work. */
const WORK_PARAGRAPHS = 12;

type Block = ProjectedReportSection["blocks"][number];

interface WorksReportInput {
  readonly summary: ReportSummary;
  readonly presentation: ReportPresentation;
  readonly facts: ReportWorks;
  readonly locale: ReportLocale;
  readonly form: ReportSourceForm;
}

/** What every section of the report is written from. */
interface WorksReport extends ReportWorksReading, Pick<WorksReportInput, "presentation" | "form"> {
  readonly l: (typeof REPORT_PRESENTATION_TEXT)[ReportLocale];
}

const text = reportMarkdownText;
const line = (value: string) => text(value.replace(/\s+/g, " ").trim());
const code = (value: string) => `\`${value.replace(/\s+/g, " ").replaceAll("`", "")}\``;

function sourceIds({ form, l }: WorksReport, ids: readonly string[]): string[] {
  return form === "list" && ids.length ? ["", `${l.sources}: ${ids.map(text).join(", ")}`] : [];
}

/** A block as one list item, with its sources under it. */
function blockItem(report: WorksReport, block: Block): string[] {
  return [`- ${line(block.title)}${report.t.colon}${line(block.detail)}`, ...sourceIds(report, block.sourceSessionIds)];
}

function headLines({ summary, presentation, l }: WorksReport): string[] {
  const { hidden } = presentation.state;
  return [
    `# ${line(summary.title)}`,
    "",
    `${text(summary.range.from)} — ${text(summary.range.to)} · ${
      summary.timeZone === undefined ? l.zoneNotRecorded : `${l.calendar} ${text(summary.timeZone)}`
    }`,
    "",
    text(summary.executiveSummary),
    ...(hidden.length ? ["", `${l.hidden}: ${hidden.map((key) => l.sections[key]).join(", ")}`] : []),
  ];
}

function topWorkLines(report: WorksReport): string[] {
  const { t, works } = report;
  const top = reportTopWorks(report);
  if (!top.length) return [];
  return [
    "",
    `| ${t.did} | ${t.stands} |`,
    "| --- | --- |",
    ...top.map(({ block, work }) => `| ${line(block.title)} | ${reportWorkStands(report, work)} |`),
    ...(works.length > top.length ? ["", t.more(works.length - top.length)] : []),
  ];
}

function topDecisionLines(report: WorksReport): string[] {
  const { t, decisions } = report;
  const first = reportTopDecisions(report);
  if (!first.length) return [];
  return [
    "",
    `**${t.decisions}**`,
    "",
    ...first.map((decision) => `- ${line(decision.title)}`),
    ...(decisions.length > first.length ? [`- ${t.more(decisions.length - first.length)}`] : []),
  ];
}

function runningLines({ t, facts: { running } }: WorksReport): string[] {
  if (!running?.total) return [];
  const more = running.total - running.titles.length;
  return [
    "",
    `${t.running(running.total)}${running.titles.map(line).join(t.list)}${more ? t.aside(t.moreWorks(more)) : ""}`,
  ];
}

/** What came or changed after the report. */
function laterLines(report: WorksReport): string[] {
  const { t, facts } = report;
  if (facts.laterUnknown) return ["", t.unknownSince];
  const { first, more } = reportLaterRecords(report);
  if (!first.length) return [];
  return [
    "",
    `**${t.since}**`,
    "",
    ...first.map((record) => `- ${line(record.title)}${t.aside(reportLaterAbout(report, record))}`),
    ...(more ? [`- ${t.moreItems(more)}`] : []),
  ];
}

/** What nothing checked, and what the work still has to do. */
function leftOfWorkLines({ t }: WorksReport, work: ReportWork): string[] {
  const listed = (lead: string, items: readonly string[], separator: string, omitted: number) => [
    "",
    `${lead}${items.map(line).join(separator)}${omitted > 0 ? t.aside(t.moreItems(omitted)) : ""}`,
  ];
  return [
    ...(work.gapCount ? listed(t.notChecked, work.gaps, t.list, work.gapCount - work.gaps.length) : []),
    ...(work.earlierGapCount
      ? listed(t.earlierGaps, work.earlierGaps, t.list, work.earlierGapCount - work.earlierGaps.length)
      : []),
    ...(work.openItems.length ? listed(t.stillOpen, work.openItems, t.clauses, work.openItemsOmitted) : []),
  ];
}

/** The branch and files an unfinished work stopped at. */
function lastTouchedLines({ t }: WorksReport, work: ReportWork): string[] {
  const stopped = [...(work.branch ? [code(work.branch)] : []), ...work.files.map(code)];
  if (!stopped.length) return [];
  const files = work.fileCount > work.files.length ? ` ${t.files(work.fileCount)}` : "";
  return ["", `${t.lastTouched}${t.colon}${stopped.join(t.list)}${files}`];
}

function workLines(report: WorksReport, { block, work }: ReportWorkEntry, heading: string): string[] {
  const { t, l } = report;
  return [
    "",
    `${heading} ${line(block.title)} · ${reportWorkLabel(report, work)}${block.edited ? ` (${l.edited})` : ""}`,
    "",
    text(block.detail),
    ...reportWorkDecisions(report, block).flatMap((decision) => [
      "",
      `- ${line(decision.title)}${t.colon}${line(decision.detail)}`,
    ]),
    ...leftOfWorkLines(report, work),
    ...lastTouchedLines(report, work),
    ...sourceIds(report, block.sourceSessionIds),
  ];
}

/** A paragraph for each of the first works, under their projects in a long period. */
function paragraphLines(report: WorksReport): string[] {
  return reportWorkGroups(report, report.works.slice(0, WORK_PARAGRAPHS)).flatMap(({ project, entries }) => [
    ...(project === undefined ? [] : ["", `## ${line(project)}`]),
    ...entries.flatMap((entry) => workLines(report, entry, project === undefined ? "##" : "###")),
  ]);
}

/** The decisions no paragraph states. */
function acrossLines(report: WorksReport): string[] {
  const across = reportDecisionsAcross(report, report.works.slice(0, WORK_PARAGRAPHS));
  if (!across.length) return [];
  return ["", `## ${report.t.decisionsAcross}`, "", ...across.flatMap((decision) => blockItem(report, decision))];
}

function riskLines(report: WorksReport): string[] {
  const { t, risks } = report;
  return risks.length ? ["", `## ${t.uncertain}`, "", ...risks.flatMap((risk) => blockItem(report, risk))] : [];
}

/** A work past the paragraphs; it counts the open items its paragraph would have named. */
function otherWorkLine(report: WorksReport, { block, work }: ReportWorkEntry): string {
  const { t } = report;
  const open = work.openItems.length + work.openItemsOmitted;
  return `- ${line(block.title)} · ${reportWorkLabel(report, work)}${open ? t.aside(t.openItems(open)) : ""}`;
}

function otherLines(report: WorksReport): string[] {
  const { t, facts, works, form } = report;
  const other = [
    ...works.slice(WORK_PARAGRAPHS).map((entry) => otherWorkLine(report, entry)),
    ...facts.others.map(
      (source) =>
        `- ${line(source.title)}${t.aside(reportOtherAbout(report, source))}${form === "list" ? ` ${text(source.sessionId)}` : ""}`,
    ),
    ...reportUnlistedSources(report).map((counted) => `- ${counted}`),
  ];
  return other.length ? ["", `## ${t.otherWork}`, "", ...other] : [];
}

/** The open items nothing picked up. */
function unhandledLines({ t, facts }: WorksReport): string[] {
  if (!facts.unhandled.length) return [];
  return [
    "",
    `## ${t.left}`,
    "",
    t.leftRule,
    "",
    ...facts.unhandled.map((item) => `- ${line(item.text)}${t.aside(line(item.sessionTitle))}`),
    ...(facts.unhandledOmitted ? [`- ${t.moreItems(facts.unhandledOmitted)}`] : []),
  ];
}

/** What the report was made from: how many records, as of when, what changed in them, and each by id in the list form. */
function sourceLines(report: WorksReport): string[] {
  const { summary, presentation, facts, form, t, l } = report;
  // The request's own list: a source the report did not keep is still one it was made from.
  const requested = facts.requested ?? { ids: summary.sourceSessionIds, notices: presentation.sources };
  const noted = requested.notices.map(({ sessionId, reason }) => [sessionId, l.reasons[reason]] as const);
  const counts = new Map<string, number>();
  for (const [, reason] of noted) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  const reasonOf = new Map(noted);
  return [
    "",
    "---",
    "",
    [
      t.workRecords(facts.sourceCount),
      // The version's id is an internal one, left out with the sources'.
      ...(form === "list" ? [`${l.version}: ${text(summary.id)}`] : []),
      ...(presentation.revision ? [t.adjusted(presentation.revision)] : []),
      reportStatusAsOf(report),
    ].join(" · "),
    ...(counts.size
      ? ["", `${t.sourceChanges}${t.colon}${[...counts].map(([reason, count]) => `${reason} ${count}`).join(t.list)}`]
      : []),
    ...(form === "list"
      ? [
          "",
          `## ${l.allSources}`,
          "",
          ...requested.ids.map((id) => `- ${text(id)}${reasonOf.has(id) ? ` — ${reasonOf.get(id)}` : ""}`),
        ]
      : []),
  ];
}

/** The report from top to bottom; each section is its own lines, or none. */
const SECTIONS: ReadonlyArray<(report: WorksReport) => string[]> = [
  headLines,
  topWorkLines,
  topDecisionLines,
  runningLines,
  laterLines,
  () => ["", "---"],
  paragraphLines,
  acrossLines,
  riskLines,
  otherLines,
  unhandledLines,
  sourceLines,
];

/** A report written by work as Markdown: the agent's words for each work, and where the records say it stands. */
export function reportWorksMarkdown({ presentation, form, ...input }: WorksReportInput): string {
  const report: WorksReport = {
    ...reportWorksReading({ ...input, state: presentation.state, line }),
    presentation,
    form,
    l: REPORT_PRESENTATION_TEXT[input.locale],
  };
  return [...SECTIONS.flatMap((section) => section(report)), ""].join("\n");
}
