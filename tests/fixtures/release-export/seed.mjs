// Writes a store through the public API of a built release and exports it with that release's own code.
// Synthetic data only: no real paths, names or emails.
//
// How `release-1.7.36.json` and `release-1.6.40.json` were made, and how to make one of another release (the build is
// the slow part):
//   git worktree add --detach <release> v1.7.36
//   pnpm --dir <release> install --frozen-lockfile
//   for each of core, project-policy, shared, schema, storage: pnpm --dir <release>/packages/<name> build
//   node tests/fixtures/release-export/seed.mjs <release> <new database> tests/fixtures/release-export/release-1.7.36.json
// A step the release has no method for, or refuses, is printed as skipped. 1.7.36 skips none; 1.6.40 skips the
// conventions, the Agent reviews and the save of one page section, which it lacks.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import console from "node:console";
import { everyProject } from "../../helpers/every-project.js";

const [release, databasePath, exportPath] = process.argv.slice(2);
const { WorkIntelligenceStore, LATEST_SCHEMA_VERSION } = await import(
  pathToFileURL(join(release, "packages/storage/dist/index.js")).href
);
const store = new WorkIntelligenceStore(databasePath);
const skipped = [];

function step(name, write) {
  try {
    return write();
  } catch (error) {
    skipped.push(`${name}: ${String(error.message).slice(0, 160)}`);
    return undefined;
  }
}

function must(result, outcome) {
  if (result?.outcome !== outcome) throw new Error(`expected ${outcome}, got ${JSON.stringify(result)}`);
  return result;
}

const root = join("/", "synthetic", "orchard");
const project = store.addProject("Synthetic orchard", root);
store.updateProject(project.id, { status: "tracked" });

function finalize(index, extra = {}) {
  return must(
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `orchard-${index}`,
      title: `Orchard step ${index}`,
      summary: `Checked row ${index}.`,
      workSummary: {
        outcomes: [`Row ${index} is watered.`],
        scope: ["src/row.ts"],
        decisions: [`Water row ${index} at dawn because the soil dries by noon.`],
        verification: ["The gauge was read."],
        nextSteps: [`Look at row ${index} after rain.`],
      },
      changedFiles: ["src/row.ts", `src/row-${index}.ts`],
      verification: { status: "passed", summary: "The gauge agrees.", gaps: ["Not read at night."] },
      events: [
        { type: "execution", summary: `Watered row ${index}`, details: { litres: index } },
        { type: "note", summary: `Row ${index} is dry` },
      ],
      handoffContent: `# Handoff\nRow ${index} is dry.`,
      completedAt: `2026-${String(index).padStart(2, "0")}-10T08:00:00.000Z`,
      ...extra,
    }),
    "finalized",
  ).session.id;
}

const sessions = [1, 2, 3].map((index) => finalize(index));
const [first, second, third] = sessions;
const bare = finalize(4, { changedFiles: [], verification: undefined, workSummary: undefined });

step("work summary update with decisions of both forms", () =>
  must(
    store.updateSessionWorkSummary({
      sessionId: second,
      idempotencyKey: "orchard-summary-2",
      mode: "patch",
      workSummary: {
        decisions: [
          { text: "Keep the hose reel by the gate because the path floods.", origin: "user_requested" },
          { text: "Prune in winter because the sap is down.", origin: "agent_autonomous" },
          { text: "Read the gauge before noon because it drifts in the heat.", origin: "agent_autonomous" },
        ],
      },
    }),
    "work_summary_updated",
  ),
);
step("work summary replaced with text decisions", () =>
  must(
    store.updateSessionWorkSummary({
      sessionId: third,
      idempotencyKey: "orchard-summary-3",
      workSummary: {
        outcomes: ["Row 3 is mulched."],
        scope: [],
        decisions: ["Mulch with straw because bark is sour."],
        verification: [],
        nextSteps: [],
      },
    }),
    "work_summary_updated",
  ),
);
step("verification updates", () => {
  store.updateSessionVerification(third, { status: "failed", summary: "The gauge broke.", gaps: ["No reading."] });
  store.updateSessionVerification(third, { status: "partial" }, "web");
});
step("metadata backfill", () => {
  const request = must(store.requestMetadataBackfill({ projectId: project.id }), "metadata_backfill_request");
  must(
    store.applyMetadataBackfill({
      requestId: request.request.id,
      updates: [
        {
          sessionId: bare,
          changedFiles: ["src/found.ts"],
          changedFilesProvenance: [{ path: "src/found.ts", sources: ["worktree"], references: ["confirmed diff"] }],
          verification: { status: "passed", summary: "Confirmed later." },
        },
      ],
    }),
    "backfill_applied",
  );
});

function record(key, extra = {}) {
  return must(
    store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: key,
      kind: "gotcha",
      title: `Orchard rule ${key}`,
      body: `Rule ${key}: the gauge sticks when it is cold.`,
      sessionId: first,
      tags: ["gauge"],
      references: ["src/row.ts"],
      ...extra,
    }),
    "knowledge_recorded",
  ).knowledge.id;
}

const rule = record("one");
step("knowledge with a scope, edited", () => {
  const scoped = record("two", { appliesTo: ["src/row.ts"] });
  must(
    store.updateKnowledge({ projectRoot: root, knowledgeId: scoped, body: "The gauge sticks below zero." }),
    "knowledge_updated",
  );
});
step("knowledge replaced", () => record("three", { supersedesId: rule }));
step("convention confirmed, then withdrawn by an edit", () => {
  const convention = record("convention", { kind: "decision" });
  must(
    store.setKnowledgeConvention({ projectRoot: root, knowledgeId: convention, confirmed: true }),
    "knowledge_updated",
  );
  must(
    store.updateKnowledge({ projectRoot: root, knowledgeId: convention, body: "Read the gauge twice." }),
    "knowledge_updated",
  );
});
step("knowledge contradicted by a Session", () => {
  const doubted = record("doubted");
  finalize(5, { appliedKnowledgeIds: [record("applied")], contradictedKnowledgeIds: [doubted] });
});

step("knowledge page", () => {
  for (const version of [1, 2]) {
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" });
    must(
      store.saveKnowledgePage({
        projectRoot: root,
        slug: "architecture",
        idempotencyKey: `orchard-page-${version}`,
        sections: [{ heading: "Rows", content: `Three rows, revision ${version}.`, sourceSessionIds: [first] }],
      }),
      "knowledge_page_saved",
    );
  }
});
step("knowledge candidates", () => {
  const request = must(store.requestKnowledgeCandidates(root), "knowledge_candidate_request");
  must(
    store.submitKnowledgeCandidates({
      requestId: request.request.id,
      candidates: [
        ["Orchard rule one", "The gauge sticks when it is cold."],
        ["The hose clogs in frost", "Drain the hose before the first frost."],
        ["The gate jams", "Lift the gate while it swings."],
      ].map(([title, body]) => ({
        sourceSessionId: first,
        kind: "gotcha",
        title,
        body,
        rationale: "The handoff says so.",
      })),
    }),
    "knowledge_candidates_submitted",
  );
});
step("agent review with results", () => {
  const request = must(
    store.requestAgentReview({ projectRoot: root, idempotencyKey: "orchard-review-request" }),
    "agent_review_request",
  );
  const context = store.getAgentReviewContext({ requestId: request.request.id });
  const [confirmed, promoted] = context.items.filter((item) => item.itemKind === "decision");
  must(
    store.submitAgentReviewVerdicts({
      requestId: request.request.id,
      idempotencyKey: "orchard-review",
      verdicts: [
        { itemKind: "decision", itemId: confirmed.id, verdict: "confirm", reason: "The record says why." },
        {
          itemKind: "decision",
          itemId: promoted.id,
          verdict: "promote",
          reason: "It holds for every row.",
          knowledge: {
            kind: "decision",
            title: "Water at dawn",
            body: "Water at dawn, because the soil dries by noon.",
          },
        },
      ],
      complete: true,
    }),
    "agent_review_verdicts_submitted",
  );
});
step("report with a presentation", () => {
  const request = must(
    store.requestReportSynthesis({ period: "month", date: "2026-02-15", projectId: project.id }),
    "report_synthesis_request",
  );
  const block = (title) => ({ title, detail: `${title} in detail.`, sourceSessionIds: [second] });
  const saved = must(
    store.saveReportSummary({
      requestId: request.request.id,
      title: "February in the orchard",
      executiveSummary: "One row was watered.",
      themes: [block("Water")],
      highlights: [block("Row 2")],
      verification: [block("Gauge")],
      comparison: [block("January")],
      risks: [block("Frost")],
      decisions: [block("Dawn")],
      nextSteps: [block("Rain")],
      sourceSessionIds: [second],
      generatedByAgent: "synthetic-agent",
      promptVersion: "synthetic-v1",
    }),
    "report_summary_saved",
  );
  store.updateReportPresentation({
    summaryId: saved.summary.id,
    expectedRevision: 0,
    state: {
      pinned: ["themes"],
      hidden: ["risks"],
      overrides: [{ section: "themes", ordinal: 0, title: "Watering", detail: "By hand." }],
    },
  });
});

step("verification in progress and not run", () => {
  finalize(6, { verification: { status: "in_progress", summary: "The gauge is settling." } });
  finalize(7, { verification: { status: "not_run" } });
});
step("changed files from git, with what happened to each", () => {
  finalize(8, {
    changedFiles: ["src/new.ts", "src/row.ts", "src/old.ts"],
    changedFilesProvenance: ["src/new.ts", "src/row.ts", "src/old.ts"].map((path) => ({ path, sources: ["git"] })),
    changedFileChanges: [
      { path: "src/new.ts", status: "added" },
      { path: "src/row.ts", status: "modified" },
      { path: "src/old.ts", status: "deleted" },
    ],
  });
});

function convention(key) {
  const id = record(key, { kind: "decision" });
  must(store.setKnowledgeConvention({ projectRoot: root, knowledgeId: id, confirmed: true }), "knowledge_updated");
  return id;
}
step("convention unmarked", () => {
  const knowledgeId = convention("unmarked");
  must(store.setKnowledgeConvention({ projectRoot: root, knowledgeId, confirmed: false }), "knowledge_updated");
});
step("convention archived", () => {
  const knowledgeId = convention("archived");
  must(store.updateKnowledge({ projectRoot: root, knowledgeId, status: "archived" }), "knowledge_updated");
});
step("convention superseded", () => record("successor", { supersedesId: convention("superseded") }));
step("convention contradicted by a Session", () => {
  finalize(9, { contradictedKnowledgeIds: [convention("needs-review")] });
});
step("convention changed by an import", () => {
  const knowledgeId = convention("import-changed");
  const exported = store.exportProjectData(everyProject(store));
  const bundle = exported.bundle ?? exported;
  const row = bundle.tables.knowledge.find(({ id }) => id === knowledgeId);
  row.body = "The gauge sticks when it is wet.";
  row.updated_at = "2099-01-01T00:00:00.000Z";
  const result = store.importProjectData({ bundle, strategy: "newer-wins" });
  if (result.updates.knowledge !== 1) throw new Error(`expected one update, got ${JSON.stringify(result.updates)}`);
});
step("agent review with a result skipped", () => {
  const request = must(
    store.requestAgentReview({ projectRoot: root, idempotencyKey: "orchard-review-request-2" }),
    "agent_review_request",
  );
  const context = store.getAgentReviewContext({ requestId: request.request.id });
  const item = context.items.find((entry) => entry.itemKind === "knowledge");
  // The Knowledge changes after the Agent read it, so the verdict on it is not applied.
  must(
    store.updateKnowledge({ projectRoot: root, knowledgeId: item.id, body: "The gauge was replaced." }),
    "knowledge_updated",
  );
  must(
    store.submitAgentReviewVerdicts({
      requestId: request.request.id,
      idempotencyKey: "orchard-review-2",
      verdicts: [{ itemKind: "knowledge", itemId: item.id, verdict: "confirm", reason: "The record says why." }],
      complete: true,
    }),
    "agent_review_verdicts_submitted",
  );
});
step("knowledge page with a section whose baseline is not the page's", () => {
  const page = { projectRoot: root, slug: "gates", title: "Gates", question: "Do the gates swing?" };
  must(store.requestKnowledgePageUpdate(page), "knowledge_page_update_requested");
  must(
    store.saveKnowledgePage({
      projectRoot: root,
      slug: "gates",
      idempotencyKey: "orchard-gates",
      sections: [{ heading: "Gate", content: "The gate swings.", sourceSessionIds: [first] }],
    }),
    "knowledge_page_saved",
  );
  // A save of one section keeps the other's baseline, which is older than the page's from then on.
  const read = must(store.getKnowledgePageContext({ projectRoot: root, slug: "gates" }), "knowledge_page_context");
  must(
    store.saveKnowledgePage({
      projectRoot: root,
      slug: "gates",
      idempotencyKey: "orchard-gates-latch",
      reviewToken: read.reviewToken,
      upsertSections: [{ heading: "Latch", content: "The latch sticks.", sourceSessionIds: [second] }],
    }),
    "knowledge_page_saved",
  );
});

const bundle = store.exportProjectData(everyProject(store));
const data = bundle.bundle ?? bundle;
store.close();
writeFileSync(exportPath, `${JSON.stringify(data, null, 1)}\n`);
console.log(
  JSON.stringify({ latestSchemaVersion: LATEST_SCHEMA_VERSION, schemaVersion: data.schemaVersion, skipped }, null, 1),
);
