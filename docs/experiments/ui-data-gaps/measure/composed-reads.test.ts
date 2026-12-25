// Costs of the reads the front end composes (questions 1 to 3). Copy to tests/storage/ and run it alone
// with COST_OUT set to a file, which gets one line per read.
import { appendFileSync } from "node:fs";
import { it } from "vitest";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { all } from "../helpers/projector-toy.js";
import { at, copyRows, fixture } from "../helpers/repro-fixture.js";

it.each([
  [1_000, 10],
  [5_000, 10],
  [20_000, 10],
  [5_000, 500],
])("%i Sessions, %i candidates", { timeout: 60_000 }, (sessions, candidates) => {
  const f = fixture();
  const project = f.project("one");
  const result = f.store.finalizeSession({
    projectRoot: project.root,
    idempotencyKey: "seed",
    title: "Session",
    summary: "Synthetic.",
    completedAt: at(1),
    workSummary: {
      outcomes: ["Outcome"],
      scope: [],
      decisions: [{ text: "Use a lease.", origin: "agent_autonomous" }],
      verification: [],
      nextSteps: ["Water the meadow."],
    },
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (result.outcome !== "finalized") throw new Error(result.outcome);
  const seed = result.session.id;
  const request = f.store.requestKnowledgeCandidates(project.root);
  if (request.outcome !== "knowledge_candidate_request") throw new Error(request.outcome);
  const submitted = f.store.submitKnowledgeCandidates({
    requestId: request.request.id,
    candidates: [
      { sourceSessionId: seed, kind: "gotcha", title: "Seed", body: "Body.", appliesTo: ["src/**"], rationale: "Why." },
    ],
  });
  if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error(submitted.outcome);
  const copy = (table: string) =>
    copyRows(f.db, table, all<Record<string, unknown>>(f.db, `SELECT * FROM ${table}`)[0]!);
  const [addSession, addCandidate] = [copy("sessions"), copy("knowledge_candidates")];
  f.db.exec("BEGIN");
  for (let i = 0; i < sessions; i += 1) {
    const time = new Date(Date.UTC(2025, 0, 1) + (i * 365 * 86_400_000) / sessions).toISOString();
    addSession({ id: `s${i}`, idempotency_key: `s${i}`, completed_at: time });
  }
  for (let i = 1; i < candidates; i += 1) {
    addCandidate({ id: `c${i}`, title: `Title ${i}`, position: i });
  }
  f.db.exec("COMMIT");
  const show = (name: string, run: () => { outcome?: string } | undefined) => {
    const { totals, result: answer } = withReadProbe(f.db, run) as {
      totals: { executions: number; rows: number; bytes: number; vmSteps: number };
      result?: { outcome?: string };
    };
    const { executions, rows, bytes, vmSteps } = totals;
    appendFileSync(
      process.env.COST_OUT!,
      `${[sessions, candidates, name, executions, rows, bytes, vmSteps, answer?.outcome ?? ""].join(" | ")}\n`,
    );
  };
  f.store.getAttention({ pageSize: 100 });
  show("getAttention (today)", () => f.store.getAttention({ pageSize: 100 }));
  // What the navigation reads on every page now, what it reads when Today shares the request, and a second request.
  let odd = false;
  const write = () => f.store.setSessionVoid({ sessionId: "s0", voided: (odd = !odd), reason: "Synthetic." });
  for (const limit of [1, 50]) {
    write();
    show(`listKnowledgeCandidates (limit ${limit}, after a write)`, () => f.store.listKnowledgeCandidates({ limit }));
  }
  show("listKnowledgeCandidates (limit 50, no write since)", () => f.store.listKnowledgeCandidates({ limit: 50 }));
  show("getSessionDetail (whole decision)", () => f.store.getSessionDetail(seed));
  const year = { timeZone: "UTC", from: "2025-01-01", to: "2025-12-31" };
  show("getTimeline (a year, limit 1)", () => f.store.getTimeline({ ...year, limit: 1 }));
  show("getActivity (a year)", () => f.store.getActivity(year));
});
