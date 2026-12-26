// What a fork costs a reader (#722): 20,000 Knowledge items in 100 projects, with 0, 10 and 1,000 forks.
// Run after `pnpm build`: node docs/experiments/knowledge-forks/cost.mjs
import console from "node:console";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { withProcessReadProbe } from "../../../packages/storage/dist/query/read-probe.js";

const { WorkIntelligenceStore } = await import("../../../packages/storage/dist/index.js");
const { forkMarks, forkOf, openForks } = await import("../../../packages/storage/dist/knowledge-forks.js");

const ITEMS = 20_000;
const PROJECTS = 100;
const PAGE = 20;
const RUNS = 15;

function seed(directory, forks) {
  const store = new WorkIntelligenceStore(join(directory, `forks-${forks}.db`));
  const projects = Array.from({ length: PROJECTS }, (_, at) => {
    const root = join(directory, `${forks}-${at}`);
    mkdirSync(root);
    const { id } = store.addProject(`p${at}`, root);
    store.updateProject(id, { status: "tracked" });
    return { id, root };
  });
  const insert = store.databaseHandle.prepare(
    `INSERT INTO knowledge (id, project_id, idempotency_key, kind, title, body, tags_json, references_json, status,
       created_at, updated_at, supersedes_id)
     VALUES (?1, ?2, ?1, 'decision', ?1, 'Body', '[]', '[]', ?3, ?4, ?4, ?5)`,
  );
  store.databaseHandle.exec("BEGIN");
  // Each family is one replaced item with two replacements; without a fork the first of them is archived.
  for (let at = 0; at < ITEMS; at += 1) {
    const family = Math.floor(at / 3);
    const place = at % 3;
    const replaced = place > 0 && family < 1_000 ? `k${family * 3}` : null;
    const status = family < 1_000 && (place === 0 || (place === 1 && family >= forks)) ? "archived" : "active";
    const day = new Date(Date.UTC(2026, 0, 1) + at * 60_000).toISOString();
    insert.run(`k${at}`, projects[family % PROJECTS].id, status, day, replaced);
  }
  store.databaseHandle.exec("COMMIT");
  return { store, projects };
}

const median = (values) => [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)];

async function measure(run, before = () => undefined) {
  before();
  const { totals } = await withProcessReadProbe(run);
  const times = Array.from({ length: RUNS }, () => {
    before();
    const started = performance.now();
    run();
    return performance.now() - started;
  });
  return `${totals.rows} rows, ${totals.vmSteps ?? "?"} steps, ${median(times).toFixed(2)} ms`;
}

const directory = mkdtempSync(join(tmpdir(), "fork-cost-"));
try {
  for (const forks of [0, 10, 1_000]) {
    const { store, projects } = seed(directory, forks);
    const db = store.databaseHandle;
    const forked = Array.from({ length: PAGE }, (_, at) => `k${at * 3 + 2}`);
    const plain = Array.from({ length: PAGE }, (_, at) => `k${15_000 + at}`);
    const written = () => db.exec("UPDATE change_revisions SET data_revision = data_revision + 1");
    const cases = {
      "marks of a page, items that replaced one": [() => forkMarks(db, forked)],
      "marks of a page, items that replaced none": [() => forkMarks(db, plain)],
      "all undecided forks": [() => openForks(db)],
      "undecided forks of one project": [() => openForks(db, projects[0].id)],
      "one item's branches": [() => forkOf(db, "k0")],
      "pending list, first read after a write": [() => store.getAttention({}), written],
      "pending list, read again": [() => store.getAttention({})],
      "Knowledge list of a project": [() => store.searchKnowledge({ projectRoot: projects[0].root, limit: PAGE })],
    };
    for (const [name, [run, before]] of Object.entries(cases)) {
      console.log(`${forks} forks | ${name} | ${await measure(run, before)}`);
    }
    store.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
