import {
  projectReportSummary,
  reportMarkdownText,
  type ProjectedReportSection,
  type ReportOtherSource,
  type ReportPresentation,
  type ReportSummary,
  type ReportWork,
  type ReportWorks,
} from "@work-intelligence/core";

import { REPORT_PRESENTATION_TEXT, REPORT_WORKS_TEXT, type ReportSourceForm } from "./report-summary-text.js";

/** The paragraphs a report gives its works; the rest are a line each among the other work. */
const WORK_PARAGRAPHS = 12;
/** A period longer than this puts its paragraphs under their projects. */
const PROJECT_GROUP_DAYS = 31;
const SINCE_LINES = 3;

type Block = ProjectedReportSection["blocks"][number];

interface WorkEntry {
  readonly block: Block;
  readonly work: ReportWork;
}

interface WorksReportInput {
  readonly summary: ReportSummary;
  readonly presentation: ReportPresentation;
  readonly facts: ReportWorks;
  readonly locale: "zh-TW" | "en-US";
  readonly form: ReportSourceForm;
}

/** What every section of the report is written from. */
interface WorksReport extends Omit<WorksReportInput, "locale"> {
  readonly t: (typeof REPORT_WORKS_TEXT)[WorksReportInput["locale"]];
  readonly l: (typeof REPORT_PRESENTATION_TEXT)[WorksReportInput["locale"]];
  /** In the order the agent wrote them, which the report keeps everywhere. */
  readonly works: readonly WorkEntry[];
  readonly decisions: readonly Block[];
  readonly risks: readonly Block[];
  /** The days of the report's period, both ends included. */
  readonly days: number;
}

/** How many rows the top of a report has, by the days of its period; none for a day of a few works. */
function topLimits(days: number, works: number) {
  if (days <= 1) return works <= 3 ? undefined : { done: 2, unfinished: 5, decisions: 2 };
  return days <= 7 ? { done: 3, unfinished: 5, decisions: 3 } : { done: 5, unfinished: 5, decisions: 5 };
}

/** The first `limit`, or all of them where only one would be left to "one more". */
function capped<T>(items: readonly T[], limit: number): readonly T[] {
  return items.length - limit === 1 ? items : items.slice(0, limit);
}

const isUnfinished = (work: ReportWork) => work.state !== "done" && work.state !== "unknown";

function statusTime(readAt: string, timeZone: string | undefined): string {
  const time = new Intl.DateTimeFormat("sv-SE", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: timeZone ?? "UTC",
  }).format(new Date(readAt));
  return timeZone === undefined ? `${time} UTC` : time;
}

const text = reportMarkdownText;
const line = (value: string) => text(value.replace(/\s+/g, " ").trim());
const code = (value: string) => `\`${value.replace(/\s+/g, " ").replaceAll("`", "")}\``;

function periodDays({ from, to }: ReportSummary["range"]): number {
  return Math.round((Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / 86_400_000) + 1;
}

/** Everything the sections read, worked out once. */
function worksReport({ locale, ...input }: WorksReportInput): WorksReport {
  const { summary, presentation, facts } = input;
  const shown = new Map(
    projectReportSummary(summary, presentation.state).map((section) => [section.key, section.blocks]),
  );
  return {
    ...input,
    t: REPORT_WORKS_TEXT[locale],
    l: REPORT_PRESENTATION_TEXT[locale],
    works: (shown.get("highlights") ?? []).map((block) => ({ block, work: facts.works[block.ordinal]! })),
    decisions: shown.get("decisions") ?? [],
    risks: shown.get("risks") ?? [],
    days: periodDays(summary.range),
  };
}

/** The title of a work, also of one whose section is hidden. */
function workTitle({ works, summary }: WorksReport, ordinal: number): string {
  return line(works.find(({ block }) => block.ordinal === ordinal)?.block.title ?? summary.highlights[ordinal]!.title);
}

/** The work whose block cites every one of `ids`. */
function workCiting({ works }: WorksReport, ids: readonly string[]): WorkEntry | undefined {
  return works.find(({ block }) => ids.length > 0 && ids.every((id) => block.sourceSessionIds.includes(id)));
}

function sourceIds({ form, l }: WorksReport, ids: readonly string[]): string[] {
  return form === "list" && ids.length ? ["", `${l.sources}: ${ids.map(text).join(", ")}`] : [];
}

function stateText({ t }: WorksReport, work: ReportWork): string {
  switch (work.state) {
    case "failure_left":
      return t.failureLeft(work.verification!, work.leftCount);
    case "open":
      return t.unfinished[work.verification!];
    case "done":
      return t.done[work.verification!];
    default:
      return t.state[work.state];
  }
}

/** The state of a work and what qualifies it. */
function label(report: WorksReport, work: ReportWork): string {
  const { t } = report;
  return [
    stateText(report, work),
    ...(work.laterUnread ? [t.unread] : []),
    ...(isUnfinished(work) && work.continuedIn !== undefined
      ? [t.continuedIn(workTitle(report, work.continuedIn))]
      : []),
  ].join(t.clauses);
}

/** Where a work stands, with what it was when the report was written where that differs. */
function stands(report: WorksReport, work: ReportWork): string {
  const { t } = report;
  const { since } = work;
  if (!since) return label(report, work);
  const afterReport = since.when === "new" || since.when === "changed";
  const now = (afterReport ? t.after : t.later)(line(since.title), label(report, work));
  if (!since.then) return now.charAt(0).toUpperCase() + now.slice(1);
  return (afterReport ? t.then : t.before)(t.status[since.then], now);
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

/** The table at the top: so many unfinished works and so many others, each at its own place. */
function topWorkLines(report: WorksReport, limits: { done: number; unfinished: number }): string[] {
  const { t, works } = report;
  const chosen = new Set([
    ...works.filter(({ work }) => isUnfinished(work)).slice(0, limits.unfinished),
    ...works.filter(({ work }) => !isUnfinished(work)).slice(0, limits.done),
  ]);
  const top = works.length - chosen.size === 1 ? works : works.filter((entry) => chosen.has(entry));
  return [
    ...(top.length
      ? [
          "",
          `| ${t.did} | ${t.stands} |`,
          "| --- | --- |",
          ...top.map(({ block, work }) => `| ${line(block.title)} | ${stands(report, work)} |`),
        ]
      : []),
    ...(works.length > top.length ? ["", t.more(works.length - top.length)] : []),
  ];
}

function topDecisionLines({ t, decisions }: WorksReport, limit: number): string[] {
  if (!decisions.length) return [];
  const first = capped(decisions, limit);
  return [
    "",
    `**${t.decisions}**`,
    "",
    ...first.map((decision) => `- ${line(decision.title)}`),
    ...(decisions.length > first.length ? [`- ${t.more(decisions.length - first.length)}`] : []),
  ];
}

function topLines(report: WorksReport): string[] {
  const limits = topLimits(report.days, report.works.length);
  return limits ? [...topWorkLines(report, limits), ...topDecisionLines(report, limits.decisions)] : [];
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
function laterLines({ t, facts, works }: WorksReport): string[] {
  if (facts.laterUnknown) return ["", t.unknownSince];
  const later = [
    ...new Map(works.flatMap(({ work }) => work.later).map((record) => [record.sessionId, record])).values(),
  ];
  // Every work is shown or, with its section hidden, none is, so the count over all works is this list's.
  if (!later.length) return [];
  // A list some work cut holds far more than the lines here, so this never ends on "one more" for one line.
  const first = capped(later, SINCE_LINES);
  const more = facts.laterCount - first.length;
  return [
    "",
    `**${t.since}**`,
    "",
    ...first.map((record) => {
      const about = [t.status[record.verification], ...(record.when === "changed" ? [t.changedSince] : [])];
      return `- ${line(record.title)}${t.aside(about.join(t.list))}`;
    }),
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

function workLines(report: WorksReport, { block, work }: WorkEntry, heading: string): string[] {
  const { t, l, decisions } = report;
  return [
    "",
    `${heading} ${line(block.title)} · ${label(report, work)}${block.edited ? ` (${l.edited})` : ""}`,
    "",
    text(block.detail),
    ...decisions
      .filter((decision) => workCiting(report, decision.sourceSessionIds)?.block === block)
      .flatMap((decision) => ["", `- ${line(decision.title)}${t.colon}${line(decision.detail)}`]),
    ...leftOfWorkLines(report, work),
    ...lastTouchedLines(report, work),
    ...sourceIds(report, block.sourceSessionIds),
  ];
}

/** A paragraph for each of the first works, under their projects in a long period. */
function paragraphLines(report: WorksReport): string[] {
  const entries = report.works.slice(0, WORK_PARAGRAPHS);
  const under = (own: readonly WorkEntry[], heading: string) =>
    own.flatMap((entry) => workLines(report, entry, heading));
  if (report.days > PROJECT_GROUP_DAYS) {
    const projectOf = ({ work }: WorkEntry) => work.projectName ?? report.t.noProject;
    return [...new Set(entries.map(projectOf))].flatMap((project) => [
      "",
      `## ${line(project)}`,
      ...under(
        entries.filter((entry) => projectOf(entry) === project),
        "###",
      ),
    ]);
  }
  return under(entries, "##");
}

/** The decisions no paragraph states. */
function acrossLines(report: WorksReport): string[] {
  const { t, works, decisions } = report;
  const paragraphs = new Set(works.slice(0, WORK_PARAGRAPHS));
  const across = decisions.filter((decision) => {
    const owner = workCiting(report, decision.sourceSessionIds);
    return !owner || !paragraphs.has(owner);
  });
  if (!across.length) return [];
  return ["", `## ${t.decisionsAcross}`, "", ...across.flatMap((decision) => blockItem(report, decision))];
}

function riskLines(report: WorksReport): string[] {
  const { t, risks } = report;
  return risks.length ? ["", `## ${t.uncertain}`, "", ...risks.flatMap((risk) => blockItem(report, risk))] : [];
}

/** A work past the paragraphs; it counts the open items its paragraph would have named. */
function otherWorkLine(report: WorksReport, { block, work }: WorkEntry): string {
  const { t } = report;
  const open = work.openItems.length + work.openItemsOmitted;
  return `- ${line(block.title)} · ${label(report, work)}${open ? t.aside(t.openItems(open)) : ""}`;
}

function otherSourceState({ t }: WorksReport, source: ReportOtherSource): string {
  if (source.state === "failure_left")
    return t.failureLeft(source.next?.verification ?? source.verification, source.leftCount);
  const then = t.status[source.verification];
  return source.next ? `${then} → ${t.after(line(source.next.title), t.status[source.next.verification])}` : then;
}

/** A source no work cites. */
function otherSourceLine(report: WorksReport, source: ReportOtherSource): string {
  const { t } = report;
  const about = [
    line(source.projectName),
    otherSourceState(report, source),
    ...(source.state === "unknown" ? [t.state.unknown] : []),
    ...(source.continuedIn === undefined ? [] : [t.continuedIn(workTitle(report, source.continuedIn))]),
    ...(source.openItems ? [t.openItems(source.openItems)] : []),
  ];
  const id = report.form === "list" ? ` ${text(source.sessionId)}` : "";
  return `- ${line(source.title)}${t.aside(about.join(t.list))}${id}`;
}

function otherLines(report: WorksReport): string[] {
  const { t, facts, works } = report;
  const other = [
    ...works.slice(WORK_PARAGRAPHS).map((entry) => otherWorkLine(report, entry)),
    ...facts.others.map((source) => otherSourceLine(report, source)),
    ...facts.othersOmitted.map((more) => `- ${t.projectMore(line(more.projectName), more.count, more.unfinished)}`),
    ...(facts.voided ? [`- ${t.voided(facts.voided)}`] : []),
    ...(facts.unreadable ? [`- ${t.unreadable(facts.unreadable)}`] : []),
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
function sourceLines({ summary, presentation, facts, form, t, l }: WorksReport): string[] {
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
      l.workRecords(facts.sourceCount),
      // The version's id is an internal one, left out with the sources'.
      ...(form === "list" ? [`${l.version}: ${text(summary.id)}`] : []),
      ...(presentation.revision ? [t.adjusted(presentation.revision)] : []),
      t.statusAsOf(statusTime(facts.readAt, summary.timeZone)),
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
  topLines,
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
export function reportWorksMarkdown(input: WorksReportInput): string {
  const report = worksReport(input);
  return [...SECTIONS.flatMap((section) => section(report)), ""].join("\n");
}
