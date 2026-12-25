import { World, accept, done, expectOutcome, symptom, tick } from "./lib.mjs";

const w = new World();
const day = "2029-12-20";
const one = w.session("one", { completedAt: `${day}T08:00:00.000Z` });
const request = () => {
  tick();
  return expectOutcome(
    w.store.createReportSynthesisRequest({ period: "day", date: day, timeZone: "UTC", projectId: w.project.id }),
    "report_synthesis_request",
  ).request.id;
};
const save = (requestId, sourceSessionIds) => {
  tick();
  return w.store.saveReportSummary({
    requestId,
    title: `From ${sourceSessionIds.length}`,
    executiveSummary: "A fictional day.",
    highlights: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds,
    generatedByAgent: "synthetic-agent",
    promptVersion: "report-synthesis-v2",
  });
};
const state = () => ({
  count: w.db.prepare("SELECT COUNT(*) AS n FROM report_summaries").get().n,
  current: w.store.listReportSummaries({ period: "day", date: day, projectId: w.project.id }).summaries.map((s) => s.id),
});

const requestA = request();
const a = save(requestA, [one]).summary.id;
const again = save(requestA, [one]);
accept(2, "an immediate resend is a duplicate of the same version", [again.duplicate, again.summary.id], [true, a]);
const two = w.session("two", { completedAt: `${day}T09:00:00.000Z` });
const b = save(request(), [one, two]);
accept(2, "a new request publishes the next version", [b.duplicate, state().current], [false, [b.summary.id]]);

const late = save(requestA, [one]);
symptom("resending A leaves B current and adds no version", state(), { count: 2, current: [b.summary.id] });
accept(1, "the resend answers duplicate with A's id", [late.duplicate, late.summary?.id], [true, a]);
accept(1, "A keeps its content", w.db.prepare("SELECT title FROM report_summaries WHERE id = ?").get(a)?.title, "From 1");

w.store.deleteReportSummary(late.summary.id);
if (late.summary.id !== a) w.store.deleteReportSummary(a);
const before = state();
const gone = save(requestA, [one]);
accept(3, "after A is deleted a resend rebuilds nothing", state(), before);
accept(3, "the answer after deletion is a defined refusal", gone.outcome, "report_summary_request_not_ready");
done(602);
