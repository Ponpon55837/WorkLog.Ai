import type { ReportMetricComparison, WorkReport } from "@work-intelligence/core";
import { calendarDateIn } from "@work-intelligence/core";

import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import { reportMarkdownText } from "./report-presentation-export.js";
import { REPORT_MARKDOWN_TEXT, sourceIdLines } from "./report-summary-text.js";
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

export class ReportBuilder {
  public filenamePart(value: string): string {
    const normalized = value
      .normalize("NFKC")
      .replace(/[^a-zA-Z0-9\u4e00-\u9fff]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60);
    return normalized || "all-projects";
  }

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

    const { currentPeriod, previousPeriod } = report.sessionTruncation;
    if (currentPeriod || previousPeriod) {
      lines.push(`## ${t("coverageHeading")}`, "");
      if (currentPeriod) lines.push(t("currentCut"), "");
      if (previousPeriod) lines.push(t("previousCut"), "");
      if (currentPeriod) lines.push(t("listed", { shown: report.sessions.length, total: report.totals.sessions }), "");
      lines.push(t("coverageRule"), "");
    }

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

    const { verification, passedWithGaps } = report.totals;
    lines.push(
      `## ${t("verificationHeading")}`,
      "",
      ...markdownTable(
        [t("status"), t("count")],
        [
          [t("passed"), verification.passed],
          ...(passedWithGaps > 0 ? [[t("passedWithGaps"), passedWithGaps]] : []),
          [t("failed"), verification.failed],
          [t("notRun"), verification.not_run],
          [t("notSupplied"), verification.not_supplied],
        ],
      ),
      "",
    );

    lines.push(`## ${t("risksHeading")}`, "");
    if (shown.risks.length === 0) {
      lines.push(t("noRisks"), "");
    } else {
      for (const risk of shown.risks) {
        const sources = aside(t("riskSources", { count: risk.sourceSessionIds.length }));
        lines.push(`- **${markdownInline(risk.label)}** — ${markdownInline(risk.detail)}${sources}`);
      }
      lines.push("");
    }

    lines.push(`## ${t("decisionsHeading")}`, "");
    if (report.decisions.length === 0) {
      lines.push(t("noDecisions"), "");
    } else {
      for (const decision of report.decisions) {
        lines.push(
          `- **${markdownInline(decision.summary)}** — ${markdownInline(decision.sessionTitle)}${aside(decision.occurredAt)}`,
        );
      }
      lines.push("");
    }

    if (report.inProgress.total > 0) {
      const { total, sessions } = report.inProgress;
      lines.push(`## ${t("inProgressHeading")}`, "", t("inProgressRule"), "");
      for (const item of sessions) {
        lines.push(`- ${markdownInline(item.title)}${when(item)}`);
      }
      if (total > sessions.length) {
        lines.push(`- ${t("moreInProgress", { count: total - sessions.length })}`);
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
          [t("project"), t("sessions"), t("events"), t("sourceSessions")],
          report.projects.map((project) => [
            markdownInline(project.projectName),
            project.sessionCount,
            project.eventCount,
            project.sourceSessionIds.length,
          ]),
        ),
        "",
      );
    }

    lines.push(`## ${t("evidenceHeading")}`, "", ...(evidenceNote ? [evidenceNote, ""] : []));
    if (shown.evidence.length === 0) {
      lines.push(t("noEvidence"), "");
    } else {
      for (const evidence of shown.evidence) {
        const reference = evidence.reference ? ` · ${markdownInline(evidence.reference)}` : "";
        const source = aside(markdownInline(evidence.sessionTitle) + reference);
        lines.push(`- **${markdownInline(evidence.label)}** — ${markdownInline(evidence.detail)}${source}`);
      }
      lines.push("");
    }

    lines.push(...sourceIdLines(report.sourceSessionIds, (ids) => ["---", "", t("sourceIds", { ids })]));
    return `${lines.join("\n")}\n`;
  }
}
