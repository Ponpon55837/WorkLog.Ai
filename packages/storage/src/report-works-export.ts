import {
  projectReportSummary,
  reportMarkdownText,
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

type Locale = "zh-TW" | "en-US";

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

/** A report written by work as Markdown: the agent's words for each work, and where the records say it stands. */
export function reportWorksMarkdown(
  summary: ReportSummary,
  presentation: ReportPresentation,
  facts: ReportWorks,
  locale: Locale,
  form: ReportSourceForm,
): string {
  const t = REPORT_WORKS_TEXT[locale],
    l = REPORT_PRESENTATION_TEXT[locale];
  const text = (value: string) => reportMarkdownText(value);
  const line = (value: string) => text(value.replace(/\s+/g, " ").trim());
  const code = (value: string) => `\`${value.replace(/\s+/g, " ").replaceAll("`", "")}\``;
  const sourceIds = (ids: readonly string[]) =>
    form === "list" && ids.length ? ["", `${l.sources}: ${ids.map(text).join(", ")}`] : [];

  const shown = new Map(
    projectReportSummary(summary, presentation.state).map((section) => [section.key, section.blocks]),
  );
  const blocks = shown.get("highlights") ?? [];
  const titleOf = (ordinal: number) =>
    line(blocks.find((block) => block.ordinal === ordinal)?.title ?? summary.highlights[ordinal]!.title);
  // In the order the agent wrote them, which the report keeps everywhere.
  const works = blocks.map((block) => ({ block, work: facts.works[block.ordinal]! }));

  const state = (work: ReportWork): string => {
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
  };
  const label = (work: ReportWork) =>
    [
      state(work),
      ...(work.laterUnread ? [t.unread] : []),
      ...(isUnfinished(work) && work.continuedIn !== undefined ? [t.continuedIn(titleOf(work.continuedIn))] : []),
    ].join(t.clauses);
  const stands = (work: ReportWork): string => {
    const { since } = work;
    if (!since) return label(work);
    const afterReport = since.when === "new" || since.when === "changed";
    const now = (afterReport ? t.after : t.later)(line(since.title), label(work));
    if (!since.then) return now.charAt(0).toUpperCase() + now.slice(1);
    return (afterReport ? t.then : t.before)(t.status[since.then], now);
  };

  const decisions = shown.get("decisions") ?? [];
  const workOf = (ids: readonly string[]) =>
    works.find(({ block }) => ids.length > 0 && ids.every((id) => block.sourceSessionIds.includes(id)));

  const from = summary.range.from.slice(0, 10),
    to = summary.range.to.slice(0, 10);
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  const lines = [
    `# ${line(summary.title)}`,
    "",
    `${text(summary.range.from)} — ${text(summary.range.to)} · ${
      summary.timeZone === undefined ? l.zoneNotRecorded : `${l.calendar} ${text(summary.timeZone)}`
    }`,
    "",
    text(summary.executiveSummary),
  ];
  if (presentation.state.hidden.length)
    lines.push("", `${l.hidden}: ${presentation.state.hidden.map((key) => l.sections[key]).join(", ")}`);

  const limits = topLimits(days, works.length);
  if (limits) {
    // The top has so many unfinished works and so many others, each at its own place.
    const chosen = new Set([
      ...works.filter(({ work }) => isUnfinished(work)).slice(0, limits.unfinished),
      ...works.filter(({ work }) => !isUnfinished(work)).slice(0, limits.done),
    ]);
    let top = works.filter((entry) => chosen.has(entry));
    if (works.length - top.length === 1) top = works;
    if (top.length)
      lines.push(
        "",
        `| ${t.did} | ${t.stands} |`,
        "| --- | --- |",
        ...top.map(({ block, work }) => `| ${line(block.title)} | ${stands(work)} |`),
      );
    if (works.length > top.length) lines.push("", t.more(works.length - top.length));
    if (decisions.length) {
      const first = capped(decisions, limits.decisions);
      lines.push("", `**${t.decisions}**`, "", ...first.map((decision) => `- ${line(decision.title)}`));
      if (decisions.length > first.length) lines.push(`- ${t.more(decisions.length - first.length)}`);
    }
  }

  if (facts.running?.total) {
    const more = facts.running.total - facts.running.titles.length;
    lines.push(
      "",
      `${t.running(facts.running.total)}${facts.running.titles.map(line).join(t.list)}${
        more ? t.aside(t.moreWorks(more)) : ""
      }`,
    );
  }

  if (facts.laterUnknown) lines.push("", t.unknownSince);
  else {
    const later = [
      ...new Map(works.flatMap(({ work }) => work.later).map((record) => [record.sessionId, record])).values(),
    ];
    // Every work is shown or, with its section hidden, none is, so the count over all works is this list's.
    if (later.length) {
      // A list some work cut holds far more than the lines here, so this never ends on "one more" for one line.
      const first = capped(later, SINCE_LINES);
      lines.push(
        "",
        `**${t.since}**`,
        "",
        ...first.map((record) => {
          const about = [t.status[record.verification], ...(record.when === "changed" ? [t.changedSince] : [])];
          return `- ${line(record.title)}${t.aside(about.join(t.list))}`;
        }),
      );
      const more = facts.laterCount - first.length;
      if (more) lines.push(`- ${t.moreItems(more)}`);
    }
  }

  lines.push("", "---");
  const paragraphs = works.slice(0, WORK_PARAGRAPHS);
  const projects =
    days > PROJECT_GROUP_DAYS
      ? [...new Set(paragraphs.map(({ work }) => work.projectName ?? t.noProject))]
      : [undefined];
  for (const project of projects) {
    if (project !== undefined) lines.push("", `## ${line(project)}`);
    for (const { block, work } of paragraphs.filter(
      ({ work }) => project === undefined || (work.projectName ?? t.noProject) === project,
    )) {
      const heading = project === undefined ? "##" : "###";
      lines.push(
        "",
        `${heading} ${line(block.title)} · ${label(work)}${block.edited ? ` (${l.edited})` : ""}`,
        "",
        text(block.detail),
      );
      for (const decision of decisions)
        if (workOf(decision.sourceSessionIds)?.block === block)
          lines.push("", `- ${line(decision.title)}${t.colon}${line(decision.detail)}`);
      for (const [label, gaps, count] of [
        [t.notChecked, work.gaps, work.gapCount],
        [t.earlierGaps, work.earlierGaps, work.earlierGapCount],
      ] as const)
        if (count)
          lines.push(
            "",
            `${label}${gaps.map(line).join(t.list)}${
              count > gaps.length ? t.aside(t.moreItems(count - gaps.length)) : ""
            }`,
          );
      if (work.openItems.length)
        lines.push(
          "",
          `${t.stillOpen}${work.openItems.map(line).join(t.clauses)}${
            work.openItemsOmitted ? t.aside(t.moreItems(work.openItemsOmitted)) : ""
          }`,
        );
      const stopped = [...(work.branch ? [code(work.branch)] : []), ...work.files.map(code)];
      if (stopped.length)
        lines.push(
          "",
          `${t.lastTouched}${t.colon}${stopped.join(t.list)}${
            work.fileCount > work.files.length ? ` ${t.files(work.fileCount)}` : ""
          }`,
        );
      lines.push(...sourceIds(block.sourceSessionIds));
    }
  }

  const across = decisions.filter((decision) => {
    const owner = workOf(decision.sourceSessionIds);
    return !owner || !paragraphs.some(({ block }) => block === owner.block);
  });
  if (across.length)
    lines.push(
      "",
      `## ${t.decisionsAcross}`,
      "",
      ...across.flatMap((decision) => [
        `- ${line(decision.title)}${t.colon}${line(decision.detail)}`,
        ...sourceIds(decision.sourceSessionIds),
      ]),
    );
  const risks = shown.get("risks") ?? [];
  if (risks.length)
    lines.push(
      "",
      `## ${t.uncertain}`,
      "",
      ...risks.flatMap((risk) => [
        `- ${line(risk.title)}${t.colon}${line(risk.detail)}`,
        ...sourceIds(risk.sourceSessionIds),
      ]),
    );

  const other = [
    // A work past the paragraphs has a line, so it counts the open items its paragraph would have named.
    ...works.slice(WORK_PARAGRAPHS).map(({ block, work }) => {
      const open = work.openItems.length + work.openItemsOmitted;
      return `- ${line(block.title)} · ${label(work)}${open ? t.aside(t.openItems(open)) : ""}`;
    }),
    ...facts.others.map((source) => {
      const stands = source.next
        ? `${t.status[source.verification]} → ${t.after(line(source.next.title), t.status[source.next.verification])}`
        : t.status[source.verification];
      const verification = source.next?.verification ?? source.verification;
      const about = [
        line(source.projectName),
        source.state === "failure_left" ? t.failureLeft(verification, source.leftCount) : stands,
        ...(source.state === "unknown" ? [t.state.unknown] : []),
        ...(source.continuedIn === undefined ? [] : [t.continuedIn(titleOf(source.continuedIn))]),
        ...(source.openItems ? [t.openItems(source.openItems)] : []),
      ];
      const id = form === "list" ? ` ${text(source.sessionId)}` : "";
      return `- ${line(source.title)}${t.aside(about.join(t.list))}${id}`;
    }),
    ...facts.othersOmitted.map((more) => `- ${t.projectMore(line(more.projectName), more.count, more.unfinished)}`),
    ...(facts.voided ? [`- ${t.voided(facts.voided)}`] : []),
    ...(facts.unreadable ? [`- ${t.unreadable(facts.unreadable)}`] : []),
  ];
  if (other.length) lines.push("", `## ${t.otherWork}`, "", ...other);
  if (facts.unhandled.length)
    lines.push(
      "",
      `## ${t.left}`,
      "",
      t.leftRule,
      "",
      ...facts.unhandled.map((item) => `- ${line(item.text)}${t.aside(line(item.sessionTitle))}`),
      ...(facts.unhandledOmitted ? [`- ${t.moreItems(facts.unhandledOmitted)}`] : []),
    );

  // The request's own list: a source the report did not keep is still one it was made from.
  const requested = facts.requested ?? { ids: summary.sourceSessionIds, notices: presentation.sources };
  const reasons = new Map<string, number>();
  for (const { reason } of requested.notices) reasons.set(l.reasons[reason], (reasons.get(l.reasons[reason]) ?? 0) + 1);
  lines.push(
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
  );
  if (reasons.size)
    lines.push(
      "",
      `${t.sourceChanges}${t.colon}${[...reasons].map(([reason, count]) => `${reason} ${count}`).join(t.list)}`,
    );
  if (form === "list") {
    const noted = new Map(requested.notices.map(({ sessionId, reason }) => [sessionId, l.reasons[reason]]));
    lines.push(
      "",
      `## ${l.allSources}`,
      "",
      ...requested.ids.map((id) => `- ${text(id)}${noted.has(id) ? ` — ${noted.get(id)}` : ""}`),
    );
  }
  lines.push("");
  return lines.join("\n");
}
