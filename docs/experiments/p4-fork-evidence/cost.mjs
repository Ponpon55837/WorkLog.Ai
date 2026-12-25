// What each read and write of the prototype costs at 1,000 and 20,000 rows: executions, rows, bytes and vmSteps of the
// product's own read probe. Usage: WI_PRODUCT_ROOT=<built checkout with the three patches> node cost.mjs
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.env.WI_PRODUCT_ROOT ?? process.cwd());
const load = (path) => import(pathToFileURL(join(root, path)).href);
const { WorkIntelligenceStore } = await load("packages/storage/dist/index.js");
const { withReadProbe } = await load("packages/storage/dist/query/read-probe.js");
const { forkMarks, listForks, activeReplacements } = await load("packages/storage/dist/knowledge-forks.js");
const { copier, templateRow } = await load("packages/storage/bench/lib/synthetic-scale.mjs");
const FORKS = 10;
const PAGE = 50;
const directory = mkdtempSync(join(tmpdir(), "wi-fork-cost-"));
const id = (kind, n) => `${kind}-${String(n).padStart(8, "0")}`.padEnd(36, "0");

/** `size` replaced items with one active replacement each, FORKS more with two; `history` rows about the first fork; `beside` evidence rows in one Session. */
function build(name, { size, history, beside }) {
  const project = join(directory, name);
  mkdirSync(project);
  const store = new WorkIntelligenceStore(join(directory, `${name}.sqlite`));
  const { id: projectId } = store.addProject("Orchard", project);
  store.updateProject(projectId, { status: "tracked" });
  const db = store.db;
  const seed = store.recordKnowledge({ projectRoot: project, idempotencyKey: "seed", kind: "gotcha", title: "Template rule", body: "A synthetic rule body. ".repeat(20) }).knowledge.id;
  const session = store.finalizeSession({ projectRoot: project, idempotencyKey: "s", title: "S", summary: "S.", changedFiles: [], verification: { status: "passed" } }).session.id;
  const voided = store.attachEvidence({ sessionId: session, kind: "test", reference: "wrong", summary: "passed" }).evidence.id;
  store.setEvidenceVoid({ evidenceId: voided, voided: true, reason: "Misread." });
  const knowledge = copier(db, "knowledge", templateRow(db, "SELECT * FROM knowledge WHERE id = ?", seed));
  const audit = copier(db, "knowledge_audit", templateRow(db, "SELECT * FROM knowledge_audit WHERE knowledge_id = ?", seed));
  const evidence = copier(db, "evidence", templateRow(db, "SELECT * FROM evidence WHERE id = ?", voided), { voided_at: null, void_reason: null });
  db.exec("BEGIN");
  for (let n = 0; n < size + FORKS; n += 1) {
    knowledge({ id: id("old", n), idempotency_key: id("old", n), status: "archived" });
    knowledge({ id: id("x", n), idempotency_key: id("x", n), supersedes_id: id("old", n) });
    if (n < FORKS) knowledge({ id: id("y", n), idempotency_key: id("y", n), supersedes_id: id("old", n) });
  }
  for (let n = 0; n < history; n += 1) audit({ id: id("audit", n), knowledge_id: id("old", 0), sequence: n + 1 });
  for (let n = 0; n < beside; n += 1) evidence({ id: id("ev", n), reference: id("ev", n) });
  db.exec("COMMIT");
  return { store, db, project, session, projectId };
}

const WIDER = `WITH RECURSIVE down(root, branch, id) AS (
    SELECT k.supersedes_id, k.id, k.id FROM knowledge k INDEXED BY idx_knowledge_supersedes
     WHERE k.supersedes_id IN (SELECT supersedes_id FROM knowledge INDEXED BY idx_knowledge_supersedes
       WHERE supersedes_id IS NOT NULL GROUP BY supersedes_id HAVING COUNT(*) >= 2)
    UNION SELECT down.root, down.branch, k.id FROM down CROSS JOIN knowledge k INDEXED BY idx_knowledge_supersedes ON k.supersedes_id = down.id)
  SELECT DISTINCT down.root, down.branch FROM down CROSS JOIN knowledge k ON k.id = down.id WHERE k.status = 'active'`;

function measure(db, run) {
  let answer;
  const { totals } = withReadProbe(db, () => { answer = run(); });
  return { answer, executions: totals.executions, rows: totals.rows, bytes: totals.bytes, vmSteps: totals.vmSteps, unbounded: totals.unbounded.length };
}

const cases = {
  "marks of a page of 50 replacements, no fork": ({ db }) => forkMarks(db, Array.from({ length: PAGE }, (_, n) => ({ id: id("x", n + 100), status: "active", supersedesId: id("old", n + 100) }))).size,
  "marks of a page of 50, 10 forked": ({ db }) => forkMarks(db, Array.from({ length: PAGE }, (_, n) => ({ id: id("x", n), status: "active", supersedesId: id("old", n) }))).size,
  "every open fork (needs attention)": ({ db }) => listForks(db).length,
  "every open fork, wider rule (SQL sketch)": ({ db }) => db.prepare(WIDER).all().length,
  "active replacements of one item": ({ db }) => activeReplacements(db, [id("old", 0)]).size,
  "keep both": ({ store, project }) => store.keepKnowledgeFork({ projectRoot: project, supersededId: id("old", 0), knowledgeIds: [id("x", 0), id("y", 0)] }).outcome,
  "attach over a voided reference": ({ store, session }) => store.attachEvidence({ sessionId: session, kind: "test", reference: "wrong", summary: "failed" }).outcome,
  "correct the voided reference": ({ store, session }) => {
    const { evidence } = store.attachEvidence({ sessionId: session, kind: "test", reference: "wrong" });
    return store.attachEvidence({ sessionId: session, kind: "test", reference: "wrong", summary: "failed", correctsVoidedAt: evidence.voided.at }).outcome;
  },
};
const LARGE = 20_000;
const SMALL = 1_000;
const worlds = {
  "1,000 rows": build("small", { size: SMALL, history: 5, beside: SMALL }),
  "20,000 rows": build("large", { size: LARGE, history: 5, beside: LARGE }),
  "1,000 rows, 1,000 history rows of one fork": build("history-1", { size: SMALL, history: SMALL, beside: 0 }),
  "1,000 rows, 20,000 history rows of one fork": build("history-2", { size: SMALL, history: LARGE, beside: 0 }),
};
for (const [name, run] of Object.entries(cases)) {
  console.log(name);
  for (const [world, built] of Object.entries(worlds)) {
    if (world.includes("history") && !/forked|every open fork \(|keep/.test(name)) continue;
    console.log(`  ${world}: ${JSON.stringify(measure(built.db, () => run(built)))}`);
  }
}
for (const { store } of Object.values(worlds)) store.close();
rmSync(directory, { recursive: true, force: true });
