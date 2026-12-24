import { saveReportSummaryInputSchema } from "../../packages/schema/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

export function seedReportPresentation(store: WorkIntelligenceStore, root: string, global = false) {
  const project = store.addProject("Fictional report orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  const saved = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "presentation-source",
    title: "Fictional source",
    summary: "Verified fictional delivery.",
    completedAt: "2026-09-10T12:00:00.000Z",
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (saved.outcome !== "finalized") throw new Error("Missing synthetic source");
  const requested = store.createReportSynthesisRequest({
    period: "week",
    date: "2026-09-10",
    ...(global ? {} : { projectId: project.id }),
  });
  if (requested.outcome !== "report_synthesis_request") throw new Error("Missing synthetic request");
  store.getReportSynthesisContext({ requestId: requested.request.id });
  const block = {
    title: "Fictional outcome",
    detail: "Original verified detail.",
    sourceSessionIds: [saved.session.id],
  };
  const result = store.saveReportSummary({
    requestId: requested.request.id,
    title: "Fictional weekly report",
    executiveSummary: "Original executive summary.",
    themes: [block],
    highlights: [block],
    verification: [block],
    risks: [block],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [saved.session.id],
    generatedByAgent: "fixture",
    promptVersion: "fixture-v1",
  });
  if (result.outcome !== "report_summary_saved") throw new Error("Missing synthetic summary");
  return { project, sourceId: saved.session.id, summary: result.summary };
}

export function seedLargeReportPresentation(store: WorkIntelligenceStore, root: string, count: number) {
  const project = store.addProject("Fictional large report", root);
  store.updateProject(project.id, { status: "tracked" });
  const ids = Array.from({ length: count }, (_, index) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `large-source-${index}`,
      title: `Fictional source ${index}`,
      summary: "Verified synthetic work.",
      completedAt: new Date(Date.UTC(2026, 8, 10, 0, 0, index)).toISOString(),
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Missing source");
    return result.session.id;
  });
  const requested = store.createReportSynthesisRequest({ period: "week", date: "2026-09-10", projectId: project.id });
  if (requested.outcome !== "report_synthesis_request") throw new Error("Missing request");
  store.getReportSynthesisContext({ requestId: requested.request.id });
  const sourceSessionIds = requested.request.sourceSessionIds;
  const last = sourceSessionIds[sourceSessionIds.length - 1]!;
  const block = { title: "Fictional outcome", detail: "Original verified detail.", sourceSessionIds: [last] };
  const input = {
    requestId: requested.request.id,
    title: "Fictional large report",
    executiveSummary: "Original executive summary.",
    themes: [],
    highlights: [block],
    verification: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds,
    generatedByAgent: "fixture",
    promptVersion: "fixture-v1",
  };
  if (!saveReportSummaryInputSchema.safeParse(input).success) throw new Error("Invalid synthetic summary");
  const saved = store.saveReportSummary(input);
  if (saved.outcome !== "report_summary_saved") throw new Error("Missing synthetic summary");
  return { project, ids, last, summary: saved.summary };
}
