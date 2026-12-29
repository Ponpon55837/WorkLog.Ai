import {
  emptyReportPresentation,
  type ReportPresentation,
  type ReportSummary,
  type ReportSummaryBlock,
} from "../../packages/core/src/index.js";

export const summaryOf = (
  highlights: ReportSummaryBlock[],
  sourceSessionIds: string[],
  changes: Partial<ReportSummary> = {},
): ReportSummary => ({
  id: "report-1",
  requestId: "request-1",
  period: "week",
  range: { from: "2026-09-07", to: "2026-09-13" },
  timeZone: "UTC",
  title: "Week",
  executiveSummary: "Fictional.",
  themes: [],
  highlights,
  verification: [],
  comparison: [],
  risks: [],
  decisions: [],
  nextSteps: [],
  sourceSessionIds,
  generatedByAgent: "fixture",
  promptVersion: "report-synthesis-v5",
  createdAt: "2026-09-14T00:00:00.000Z",
  isCurrent: true,
  ...changes,
});

export const presentationOf = (changes: Partial<ReportPresentation> = {}): ReportPresentation => ({
  outcome: "report_presentation",
  summaryId: "report-1",
  revision: 0,
  state: emptyReportPresentation(),
  history: { items: [], completeness: { state: "complete", omitted: 0, unreadable: 0 } } as never,
  sources: [],
  ...changes,
});
