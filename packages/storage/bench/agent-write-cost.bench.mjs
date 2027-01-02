// What an Agent's write costs as the history it is judged by grows (human-owned text): medians in milliseconds of a
// Knowledge update by rows of history and by length, and of a page save by versions. Synthetic data only; prints and
// judges nothing. Needs `pnpm run build`.
import console from "node:console";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { WorkIntelligenceStore } from "../dist/index.js";

const RUNS = 15;
const base = mkdtempSync(join(tmpdir(), "wi-agent-write-cost-"));
let made = 0;
const fresh = (text) => `${text} ${(made += 1)}`;

function timed(write) {
  const from = performance.now();
  write();
  return performance.now() - from;
}
function median(write) {
  const times = Array.from({ length: RUNS }, () => timed(write)).sort((left, right) => left - right);
  return times[Math.floor(RUNS / 2)].toFixed(2);
}

function withProject(run) {
  const projectRoot = join(base, `project-${(made += 1)}`);
  mkdirSync(projectRoot);
  const store = new WorkIntelligenceStore(join(projectRoot, "wi.sqlite"));
  try {
    store.updateProject(store.addProject("Fictional", projectRoot).id, { status: "tracked" });
    run(store, projectRoot);
  } finally {
    store.close();
  }
}
function must(result, outcome) {
  if (result.outcome !== outcome) throw new Error(JSON.stringify(result));
  return result;
}

function knowledge(rows, width) {
  withProject((store, projectRoot) => {
    const item = { projectRoot, idempotencyKey: "k", kind: "gotcha", title: "Rule", body: "Dry." };
    const { id: knowledgeId } = must(store.recordKnowledge(item, "agent"), "knowledge_recorded").knowledge;
    const write = (actor) => () =>
      store.updateKnowledge({ projectRoot, knowledgeId, body: fresh("b".repeat(width)) }, actor);
    for (let row = 0; row < rows; row += 1) write("agent")();
    console.log(`knowledge ${rows} x ${width}: agent ${median(write("agent"))}, person ${median(write("user"))}`);
  });
}

function page(versions) {
  withProject((store, projectRoot) => {
    const session = { projectRoot, idempotencyKey: "s", title: "Work", summary: "Fictional.", changedFiles: [] };
    const sourceSessionIds = [
      must(store.finalizeSession({ ...session, verification: { status: "passed" } }), "finalized").session.id,
    ];
    const asked = { projectRoot, slug: "valves", title: "Valves", question: "How?" };
    must(store.requestKnowledgePageUpdate(asked), "knowledge_page_update_requested");
    const old = Array.from({ length: 10 }, (_, at) => ({
      heading: `Part ${at}`,
      content: "c".repeat(2000),
      sourceSessionIds,
    }));
    const sections = () => [...old, { heading: "Last", content: fresh("text"), sourceSessionIds }];
    const save = (given) => {
      const page = {
        projectRoot,
        slug: "valves",
        idempotencyKey: fresh("save"),
        sections: given,
      };
      must(store.saveKnowledgePage(page), "knowledge_page_saved");
    };
    for (let version = 0; version < versions; version += 1) save(sections());
    const change = median(() => save(sections()));
    const shorter = timed(() => save(sections().slice(1))).toFixed(2);
    console.log(`page ${versions}: ${change}, without its oldest part ${shorter}`);
  });
}

try {
  for (const width of [200, 10_000]) for (const rows of [10, 1000]) knowledge(rows, width);
  for (const versions of [5, 50, 500]) page(versions);
} finally {
  rmSync(base, { recursive: true, force: true });
}
