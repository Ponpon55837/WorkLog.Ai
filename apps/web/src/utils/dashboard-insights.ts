import type { ReportPage } from "@work-intelligence/core";

export interface DashboardInsights {
  sessions: number;
  delta: number;
  previous: number;
  topProject: { id: string; name: string; share: number } | null;
  verification: "failed" | "in_progress" | "incomplete" | "passed";
  count: number;
  notSupplied: number;
  notRun: number;
  passedWithGaps: number;
  /** Those whose verification nobody can read: they are in none of the counts above. */
  unreadable: number;
}

/** Uses full-period SQL aggregates, never the bounded source list or daily trends. */
export function dashboardInsights(
  report: Pick<ReportPage, "totals" | "comparison" | "projects" | "inProgress">,
): DashboardInsights {
  const v = report.totals.verification;
  const inProgress = report.inProgress.total;
  let top: ReportPage["projects"][number] | undefined;
  for (const project of report.projects) {
    if (
      !top ||
      project.sessionCount > top.sessionCount ||
      (project.sessionCount === top.sessionCount && project.projectId < top.projectId)
    )
      top = project;
  }
  const verification =
    v.failed > 0 ? "failed" : inProgress > 0 ? "in_progress" : v.not_supplied + v.not_run > 0 ? "incomplete" : "passed";
  return {
    sessions: report.totals.sessions,
    delta: report.comparison.sessions.delta,
    previous: report.comparison.sessions.previous,
    topProject:
      top && report.totals.sessions > 0
        ? {
            id: top.projectId,
            name: top.projectName,
            share: Math.round((top.sessionCount / report.totals.sessions) * 100),
          }
        : null,
    verification,
    count: verification === "failed" ? v.failed : verification === "in_progress" ? inProgress : v.passed,
    notSupplied: v.not_supplied,
    notRun: v.not_run,
    passedWithGaps: report.totals.passedWithGaps,
    unreadable: report.totals.unreadableSessions?.verification ?? 0,
  };
}
