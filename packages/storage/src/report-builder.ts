import type { ReportEvidence, ReportMetricComparison, WorkReport } from "@work-intelligence/core";
import { WORK_RECORDS_TEXT, calendarDateIn, reportMarkdownText } from "@work-intelligence/core";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";
import { REPORT_MARKDOWN_TEXT } from "./report-summary-text.js";
import { reportInLanguage, type ReportRiskFact } from "./report-wording.js";

function markdownInline(value: string | number | undefined): string {
  return reportMarkdownText(
    String(value ?? "—")
      .replace(/\r?\n/g, " ")
      .trim(),
  );
}

function markdownTable(columns: string[], rows: (string | number)[][]): string[] {
  return [
    `| ${columns.join(" | ")} |`,
    `| ${["---", ...columns.slice(1).map(() => "---:")].join(" | ")} |`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
  ];
}

/** A row that is there only where it counts something. */
const rowIfAny = (label: string, count: number | undefined) => (count ? [[label, count]] : []);

function evidenceLine(aside: (text: string) => string) {
  return ({ kind, label, detail, sessionTitle, reference }: ReportEvidence): string => {
    // An event's reference is its id, which is of no use to a person the report is given to.
    const shown = reference && kind !== "event" ? ` · ${markdownInline(reference)}` : "";
    return `- **${markdownInline(label)}** — ${markdownInline(detail)}${aside(markdownInline(sessionTitle) + shown)}`;
  };
}

/** A section that is one list, or `none` in its place. */
function listSection(heading: string, none: string, rows: readonly string[]): string[] {
  return [`## ${heading}`, "", ...(rows.length === 0 ? [none] : rows), ""];
}

export class ReportBuilder {
  /** `report` is the stored "zh-TW" wording; `risks` are the facts its risks were worded from. */
  public toMarkdown(
    report: WorkReport,
    risks: readonly ReportRiskFact[],
    language: DisplayLanguage,
    evidenceNote?: string,
  ): string {
    const t = <K extends keyof typeof REPORT_MARKDOWN_TEXT>(
      key: K,
      ...params: Parameters<(typeof REPORT_MARKDOWN_TEXT)[K][DisplayLanguage]>
    ): string => (REPORT_MARKDOWN_TEXT[key][language] as (...args: unknown[]) => string)(...params);
    const shown = reportInLanguage(report, risks, language);
    const aside = (text: string) => t("aside", { text });
    const change = (label: string, { current, previous, delta }: ReportMetricComparison) => [
      label,
      current,
      previous,
      delta > 0 ? `+${delta}` : delta,
    ];
    const when = (item: { startedAt?: string; updatedAt: string }, completedAt?: string) =>
      aside(
        t("times", {
          parts: [
            ...(item.startedAt ? [t("started", { at: item.startedAt })] : []),
            ...(completedAt === undefined ? [] : [t("completed", { at: completedAt })]),
            t("updated", { at: item.updatedAt }),
          ],
        }),
      );
    const lines: string[] = [
      `# ${t("title")}`,
      "",
      `- ${t("reportType", { value: t("period", { period: report.period }) })}`,
      `- ${t("range", report.range)}`,
      `- ${t("previousRange", report.previousRange)}`,
      `- ${t("scope", { value: markdownInline(report.project?.name ?? t("allProjects")) })}`,
      `- ${t("timeZone", { value: report.timezone })}`,
      "",
    ];

    lines.push(
      `## ${t("summaryHeading")}`,
      "",
      report.periodSummary,
      "",
      `## ${t("comparisonHeading")}`,
      "",
      ...markdownTable(
        [t("metric"), t("thisPeriod"), t("previousPeriod"), t("change")],
        [
          change(t("sessions"), report.comparison.sessions),
          change(t("events"), report.comparison.events),
          change(t("changedFiles"), report.comparison.changedFiles),
        ],
      ),
      "",
      t("oversizedRule"),
      "",
      `## ${t("completedHeading")}`,
      "",
    );

    if (report.sessions.length === 0) {
      lines.push(t("noCompleted"), "");
    } else {
      for (const session of report.sessions) {
        const projectSuffix = session.projectName ? ` · ${markdownInline(session.projectName)}` : "";
        const day = calendarDateIn(report.timezone, session.completedAt);
        lines.push(
          `- **${markdownInline(session.title)}** — ${markdownInline(session.summary)}${aside(day + projectSuffix)}`,
        );
      }
      lines.push("");
    }

    const { verification, passedWithGaps, unreadableSessions } = report.totals;
    lines.push(
      `## ${t("verificationHeading")}`,
      "",
      ...markdownTable(
        [t("status"), t("count")],
        [
          [t("passed"), verification.passed],
          ...rowIfAny(t("passedWithGaps"), passedWithGaps),
          [t("failed"), verification.failed],
          [t("notRun"), verification.not_run],
          [t("notSupplied"), verification.not_supplied],
          ...rowIfAny(t("unreadableVerification"), unreadableSessions?.verification),
        ],
      ),
      "",
    );

    lines.push(`## ${t("risksHeading")}`, "");
    if (shown.risks.length === 0) {
      lines.push(t("noRisks"), "");
    } else {
      for (const risk of shown.risks) {
        const sources = aside(t("riskSources", { count: risk.sourceSessionCount }));
        lines.push(`- **${markdownInline(risk.label)}** — ${markdownInline(risk.detail)}${sources}`);
      }
      lines.push("");
    }

    const decisions = report.decisions.items.map((decision) => {
      const { origin, reviewStatus: status, sessionTitle } = decision;
      const source = aside(markdownInline(sessionTitle));
      return `- **${markdownInline(decision.text)}** — ${t("decisionOrigin", { origin })} · ${t("decisionReview", { status })}${source}`;
    });
    const notes = report.notes.items.map(
      (note) => `- **${markdownInline(note.summary)}** — ${markdownInline(note.sessionTitle)}${aside(note.occurredAt)}`,
    );
    lines.push(
      ...listSection(t("decisionsHeading"), t("noDecisions"), decisions),
      ...listSection(t("notesHeading"), t("noNotes"), notes),
    );

    if (report.inProgress.total > 0) {
      const { sessions } = report.inProgress;
      lines.push(`## ${t("inProgressHeading")}`, "", t("inProgressRule"), "");
      for (const item of sessions) {
        lines.push(`- ${markdownInline(item.title)}${when(item)}`);
      }
      lines.push("");
    }

    const spanningGroups = (["startedEarlier", "continuedLater", "updatedInPeriod"] as const).filter(
      (key) => report.spanning[key].length > 0,
    );
    if (spanningGroups.length > 0) {
      lines.push(`## ${t("spanningHeading")}`, "", t("spanningRule"), "");
      for (const key of spanningGroups) {
        lines.push(`### ${t(key)}`, "");
        for (const item of report.spanning[key]) {
          lines.push(`- ${markdownInline(item.title)}${when(item, item.completedAt)}`);
        }
        lines.push("");
      }
    }

    lines.push(
      `## ${t("trendHeading")}`,
      "",
      ...markdownTable(
        [t("date"), t("sessions"), t("events")],
        report.trends.map((trend) => [trend.date, trend.sessions, trend.events]),
      ),
      "",
    );

    if (report.timeSlots.length > 0) {
      const hour = (value: number) => String(value).padStart(2, "0");
      lines.push(
        `## ${t("slotsHeading")}`,
        "",
        ...markdownTable(
          [t("slot"), t("sessions"), t("events")],
          report.timeSlots.map((slot) => [
            `${hour(slot.startHour)}:00–${hour(slot.startHour + 3)}:59`,
            slot.sessions,
            slot.events,
          ]),
        ),
        "",
      );
    }

    lines.push(`## ${t("projectsHeading")}`, "");
    if (report.projects.length === 0) {
      lines.push(t("noProjects"), "");
    } else {
      lines.push(
        ...markdownTable(
          [t("project"), t("sessions"), t("events")],
          report.projects.map((project) => [
            markdownInline(project.projectName),
            project.sessionCount,
            project.eventCount,
          ]),
        ),
        "",
      );
    }

    lines.push(`## ${t("evidenceHeading")}`, "", ...(evidenceNote ? [evidenceNote, ""] : []));
    lines.push(...(shown.evidence.length ? shown.evidence.map(evidenceLine(aside)) : [t("noEvidence")]), "");

    lines.push("---", "", WORK_RECORDS_TEXT[language](report.sourceSessionIds.length));
    return `${lines.join("\n")}\n`;
  }
}
