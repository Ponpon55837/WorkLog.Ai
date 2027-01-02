import type { ReportSummary } from "./index.js";
import {
  projectReportSummary,
  type ProjectedReportSection,
  type ReportPresentationState,
} from "./report-presentation.js";
import type { ReportLaterRecord, ReportOtherSource, ReportWork, ReportWorks, ReportWorkState } from "./report-works.js";
import { REPORT_WORKS_TEXT, type ReportLocale, type ReportWorksWording } from "./report-works-text.js";

/** A period longer than this puts its works under their projects. */
const PROJECT_GROUP_DAYS = 31;
const SINCE_LINES = 3;

type Block = ProjectedReportSection["blocks"][number];

export interface ReportWorkEntry {
  readonly block: Block;
  readonly work: ReportWork;
}

interface ReportWorksReadingInput {
  readonly summary: ReportSummary;
  readonly state: ReportPresentationState;
  readonly facts: ReportWorks;
  readonly locale: ReportLocale;
  /** One title or name as this form writes it inside a sentence. */
  readonly line: (value: string) => string;
}

/** What every part of a report written by work is read from, on screen and as Markdown. */
export interface ReportWorksReading extends Pick<ReportWorksReadingInput, "summary" | "facts" | "line"> {
  readonly t: ReportWorksWording;
  /** In the order the agent wrote them, which the report keeps everywhere. */
  readonly works: readonly ReportWorkEntry[];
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
export function cappedReportRows<T>(items: readonly T[], limit: number): readonly T[] {
  return items.length - limit === 1 ? items : items.slice(0, limit);
}

const isUnfinished = (state: ReportWorkState) => state !== "done" && state !== "unknown";

function periodDays({ from, to }: ReportSummary["range"]): number {
  return Math.round((Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / 86_400_000) + 1;
}

/** Everything the parts read, worked out once. */
export function reportWorksReading({ state, locale, ...input }: ReportWorksReadingInput): ReportWorksReading {
  const { summary, facts } = input;
  const shown = new Map(projectReportSummary(summary, state).map((section) => [section.key, section.blocks]));
  return {
    ...input,
    t: REPORT_WORKS_TEXT[locale],
    works: (shown.get("highlights") ?? []).map((block) => ({ block, work: facts.works[block.ordinal]! })),
    decisions: shown.get("decisions") ?? [],
    risks: shown.get("risks") ?? [],
    days: periodDays(summary.range),
  };
}

/** The title of a work, also of one whose section is hidden. */
function workTitle({ works, summary, line }: ReportWorksReading, ordinal: number): string {
  return line(works.find(({ block }) => block.ordinal === ordinal)?.block.title ?? summary.highlights[ordinal]!.title);
}

/** The work whose block cites every one of `ids`. */
function workCiting({ works }: ReportWorksReading, ids: readonly string[]): ReportWorkEntry | undefined {
  return works.find(({ block }) => ids.length > 0 && ids.every((id) => block.sourceSessionIds.includes(id)));
}

function stateText({ t }: ReportWorksReading, work: ReportWork): string {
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
export function reportWorkLabel(reading: ReportWorksReading, work: ReportWork): string {
  const { t } = reading;
  return [
    stateText(reading, work),
    ...(work.verification === "unreadable" || work.unreadable?.includes("verification") ? [t.status.unreadable] : []),
    ...(work.laterUnread ? [t.unread] : []),
    ...(isUnfinished(work.state) && work.continuedIn !== undefined
      ? [t.continuedIn(workTitle(reading, work.continuedIn))]
      : []),
  ].join(t.clauses);
}

/** Where a work stands, with what it was when the report was written where that differs. */
export function reportWorkStands(reading: ReportWorksReading, work: ReportWork): string {
  const { t, line } = reading;
  const { since } = work;
  if (!since) return reportWorkLabel(reading, work);
  const afterReport = since.when === "new" || since.when === "changed";
  const now = (afterReport ? t.after : t.later)(line(since.title), reportWorkLabel(reading, work));
  if (!since.then) return now.charAt(0).toUpperCase() + now.slice(1);
  return (afterReport ? t.then : t.before)(t.status[since.then], now);
}

/** The works at the top: so many unfinished ones and so many others, each at its own place; none for a short day. */
export function reportTopWorks({ days, works }: ReportWorksReading): readonly ReportWorkEntry[] {
  const limits = topLimits(days, works.length);
  if (!limits) return [];
  const chosen = new Set([
    ...works.filter(({ work }) => isUnfinished(work.state)).slice(0, limits.unfinished),
    ...works.filter(({ work }) => !isUnfinished(work.state)).slice(0, limits.done),
  ]);
  return works.length - chosen.size === 1 ? works : works.filter((entry) => chosen.has(entry));
}

/** The decisions at the top; none for a short day. */
export function reportTopDecisions({ days, works, decisions }: ReportWorksReading): readonly Block[] {
  const limits = topLimits(days, works.length);
  return limits ? cappedReportRows(decisions, limits.decisions) : [];
}

/** The first of what came or changed after the report, and how many more there are. */
export function reportLaterRecords({ facts, works }: ReportWorksReading): {
  first: readonly ReportLaterRecord[];
  more: number;
} {
  const later = [
    ...new Map(works.flatMap(({ work }) => work.later).map((record) => [record.sessionId, record])).values(),
  ];
  // Every work is shown or, with its section hidden, none is, so the count over all works is this list's.
  if (!later.length) return { first: [], more: 0 };
  // A list some work cut holds far more than the lines here, so this never ends on "one more" for one line.
  const first = cappedReportRows(later, SINCE_LINES);
  return { first, more: facts.laterCount - first.length };
}

/** What one record's verification says, or that nobody can read it. */
function statusText(
  t: ReportWorksWording,
  { verification, unreadable }: Pick<ReportOtherSource, "verification" | "unreadable">,
): string {
  return t.status[unreadable ? "unreadable" : verification];
}

/** What a line says of a record that came or changed after the report. */
export function reportLaterAbout({ t }: ReportWorksReading, record: ReportLaterRecord): string {
  return [statusText(t, record), ...(record.when === "changed" ? [t.changedSince] : [])].join(t.list);
}

/** The works under their projects in a long period, or all of them as one group without a name. */
export function reportWorkGroups(
  { days, t }: ReportWorksReading,
  entries: readonly ReportWorkEntry[],
): Array<{ project?: string; entries: readonly ReportWorkEntry[] }> {
  if (days <= PROJECT_GROUP_DAYS) return entries.length ? [{ entries }] : [];
  const projectOf = ({ work }: ReportWorkEntry) => work.projectName ?? t.noProject;
  return [...new Set(entries.map(projectOf))].map((project) => ({
    project,
    entries: entries.filter((entry) => projectOf(entry) === project),
  }));
}

/** What nothing checked, and what the work still has to do, each kind as one line with how many it leaves out. */
export function reportWorkLeftovers({ t, line }: ReportWorksReading, work: ReportWork) {
  const kinds = [
    { kind: "gaps", lead: t.notChecked, items: work.gaps, separator: t.list, total: work.gapCount },
    {
      kind: "earlier-gaps",
      lead: t.earlierGaps,
      items: work.earlierGaps,
      separator: t.list,
      total: work.earlierGapCount,
    },
    {
      kind: "open-items",
      lead: t.stillOpen,
      items: work.openItems,
      separator: t.clauses,
      total: work.openItems.length && work.openItems.length + work.openItemsOmitted,
    },
  ];
  return kinds
    .filter(({ total }) => total > 0)
    .map(({ kind, lead, items, separator, total }) => {
      const omitted = total - items.length;
      return {
        kind,
        lead,
        omitted,
        text: `${items.map(line).join(separator)}${omitted > 0 ? t.aside(t.moreItems(omitted)) : ""}`,
      };
    });
}

/** The decisions a work's own sources account for. */
export function reportWorkDecisions(reading: ReportWorksReading, block: Block): readonly Block[] {
  return reading.decisions.filter((decision) => workCiting(reading, decision.sourceSessionIds)?.block === block);
}

/** The decisions none of the works in `stated` accounts for. */
export function reportDecisionsAcross(
  reading: ReportWorksReading,
  stated: readonly ReportWorkEntry[],
): readonly Block[] {
  const paragraphs = new Set(stated);
  return reading.decisions.filter((decision) => {
    const owner = workCiting(reading, decision.sourceSessionIds);
    return !owner || !paragraphs.has(owner);
  });
}

function otherSourceState({ t, line }: ReportWorksReading, source: ReportOtherSource): string {
  if (source.state === "failure_left")
    return t.failureLeft(source.next?.verification ?? source.verification, source.leftCount);
  const then = statusText(t, source);
  return source.next ? `${then} → ${t.after(line(source.next.title), statusText(t, source.next))}` : then;
}

/** What a line says of a source no work cites. */
export function reportOtherAbout(reading: ReportWorksReading, source: ReportOtherSource): string {
  const { t, line } = reading;
  return [
    line(source.projectName),
    otherSourceState(reading, source),
    ...(source.state === "unknown" ? [t.state.unknown] : []),
    ...(source.continuedIn === undefined ? [] : [t.continuedIn(workTitle(reading, source.continuedIn))]),
    ...(source.openItems ? [t.openItems(source.openItems)] : []),
  ].join(t.list);
}

/** The other sources a report counts instead of listing: those past the list, void ones and unreadable ones. */
export function reportUnlistedSources({ t, facts, line }: ReportWorksReading): string[] {
  return [
    ...facts.othersOmitted.map((more) => t.projectMore(line(more.projectName), more.count, more.unfinished)),
    ...(facts.voided ? [t.voided(facts.voided)] : []),
    ...(facts.unreadable ? [t.unreadable(facts.unreadable)] : []),
  ];
}

/** When the states were read, in the report's own time zone. */
export function reportStatusAsOf({ t, facts, summary: { timeZone } }: ReportWorksReading): string {
  const time = new Intl.DateTimeFormat("sv-SE", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: timeZone ?? "UTC",
  }).format(new Date(facts.readAt));
  return t.statusAsOf(timeZone === undefined ? `${time} UTC` : time);
}
