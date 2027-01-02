// Run by hand; CI never runs it. Writes, with the released 1.7.28 build (schema 46), the two files the time-hash tests
// read (B32 round 4, MF-B): a database whose stored hashes were computed by 1.7 over times it stored with an offset, and
// that database's project export. Synthetic data only: no real paths, names or emails.
// Usage: node tests/fixtures/time-hashes/generate.mjs <1.7.28 checkout with packages/storage/dist built>
// (the equivalence base, e.g. WI_EQUIVALENCE_BASE_ROOT or node_modules/.cache/wi-base/3028c80a...).
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import console from "node:console";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { everyProject } from "../../helpers/every-project.js";
import { makeTemporaryDirectory } from "../../helpers/temporary-directory.ts";

const [baseRoot] = process.argv.slice(2);
if (!baseRoot) throw new Error("Usage: generate.mjs <1.7.28 checkout>");
const here = dirname(fileURLToPath(import.meta.url));
const { WorkIntelligenceStore, LATEST_SCHEMA_VERSION } = await import(
  pathToFileURL(join(baseRoot, "packages", "storage", "dist", "index.js")).href
);
if (LATEST_SCHEMA_VERSION !== 46)
  throw new Error(`Expected the 1.7.28 build (schema 46), got ${LATEST_SCHEMA_VERSION}.`);

// The same instant as 2026-01-01T00:00:00.000Z, spelled with an offset as 1.7 could store it.
const OFFSET = "2026-01-01T08:00:00+08:00";
const work = makeTemporaryDirectory("wi-time-hash-fixture-");
const root = join(work, "orchard");
mkdirSync(root);
const databasePath = join(work, "work.sqlite");
const backup = { directory: join(work, "backups") };

function must(result, outcome) {
  if (!result || result.outcome !== outcome) throw new Error(`Expected ${outcome}, got ${JSON.stringify(result)}`);
  return result;
}

let store = new WorkIntelligenceStore(databasePath, { backup });
const project = store.addProject("Synthetic orchard", root);
store.updateProject(project.id, { status: "tracked" });
const source = must(
  store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "source",
    title: "Synthetic source",
    summary: "Synthetic work with an open item.",
    completedAt: "2026-01-01T00:00:00.000Z",
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: [{ text: "Synthetic autonomous decision", origin: "agent_autonomous" }],
      verification: [],
      nextSteps: ["Synthetic open item"],
    },
  }),
  "finalized",
);
const rule = store.recordKnowledge({
  projectRoot: root,
  idempotencyKey: "rule",
  kind: "gotcha",
  title: "Synthetic rule",
  body: "Synthetic rule body.",
  // A rule that names files: its staleness, which its Attention revision and its review fingerprint read, names its
  // project (B32 round 7, M-2: a reader without that dropped every review item of the file).
  appliesTo: ["src/synthetic.ts"],
});
store.finalizeSession({
  projectRoot: root,
  idempotencyKey: "contradiction",
  title: "Synthetic contradiction",
  summary: "Synthetic contradiction.",
  contradictedKnowledgeIds: [rule.knowledge.id],
  changedFiles: ["src/synthetic.ts"],
});
store.close();

const raw = new DatabaseSync(databasePath);
raw.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?").run(OFFSET, source.session.id);
raw.prepare("UPDATE knowledge SET last_confirmed_at = ? WHERE id = ?").run(OFFSET, rule.knowledge.id);
raw.close();

// 1.7.28 computes every stored hash below over the offset text.
store = new WorkIntelligenceStore(databasePath, { backup });
const attention = store.getAttention();
for (const item of attention.items) {
  must(
    store.updateAttentionPreference({
      projectId: item.projectId,
      kind: item.kind,
      sourceId: item.sourceId,
      sourceRevision: item.sourceRevision,
      expectedRevision: item.preference?.revision ?? 0,
      action: item.kind === "metadata" ? "snooze" : "hide",
    }),
    "attention_preference",
  );
}
const cleanup = must(
  store.createOutstandingCleanupRequest({ projectId: project.id, idempotencyKey: "cleanup" }),
  "outstanding_cleanup_request_created",
);
const review = must(store.requestAgentReview({ projectRoot: root, idempotencyKey: "review" }), "agent_review_request");
const exported = store.exportProjectData(everyProject(store));
// The tests read at this instant: a snooze or a lease 1.7 stored runs out on the real calendar.
const readAt = new Date().toISOString();
const facts = {
  readAt,
  hiddenKinds: attention.items.map((item) => item.kind).sort(),
  cleanupRequestId: cleanup.request.id,
  cleanupStale: store.getOutstandingCleanupContext({ requestId: cleanup.request.id }).items.map((item) => item.stale),
  reviewRequestId: review.request.id,
  reviewStates: store
    .getAgentReviewContext({ requestId: review.request.id })
    .items.map((item) => `${item.itemKind}: ${item.state}`)
    .sort(),
  visibleAfterHiding: store.getAttention().items.length,
};
store.close();

const target = join(here, "schema-46.sqlite");
rmSync(target, { force: true });
const copy = new DatabaseSync(databasePath, { readOnly: true });
copy.prepare("VACUUM INTO ?").run(target);
copy.close();
writeFileSync(join(here, "export.json"), `${JSON.stringify(exported)}\n`);
writeFileSync(join(here, "facts.json"), `${JSON.stringify({ rootPath: root, ...facts }, null, 2)}\n`);
rmSync(work, { recursive: true, force: true });
console.log(JSON.stringify(facts));
