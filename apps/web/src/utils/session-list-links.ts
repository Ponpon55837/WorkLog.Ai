import type { RouteLocationRaw } from "vue-router";
import type { WorkReport } from "@work-intelligence/core";

/** The Sessions list of exactly the records a report counts as `totals.passedWithGaps`: its dates and its project. None when it counts none. */
export function partiallyVerifiedSessions(
  report: Pick<WorkReport, "range" | "project" | "totals">,
): RouteLocationRaw | undefined {
  if (!report.totals.passedWithGaps) return undefined;
  return {
    name: "sessions",
    query: {
      verification: "partial",
      from: report.range.from,
      to: report.range.to,
      ...(report.project ? { project: report.project.id } : {}),
    },
  };
}
