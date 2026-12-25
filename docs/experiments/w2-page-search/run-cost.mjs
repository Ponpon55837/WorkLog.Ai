// Cost of one search beside the reads the palette and the panel already run. `node run-cost.mjs <rows>`
import console from "node:console";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { withReadProbe } from "../../../packages/storage/dist/query/read-probe.js";
import { searchPages } from "./model.mjs";

const rows = Number(process.argv[2] ?? 1000);
const PROJECTS = 5;
const SECTIONS = 5;
const directory = mkdtempSync(join(tmpdir(), "w2-page-search-cost-"));
const store = new WorkIntelligenceStore(join(directory, "facts.db"), { backup: { directory: join(directory, "backups") } });
const ZH = "這一段說明備份與還原的步驟，先確認目前狀態，再依序執行，最後核對結果。";
const EN = "The nightly job copies each ledger, checks the digest and reports what it skipped. ";
/** About 4,000 characters a page, half the size limit; one page in 200 has the rare word. */
const content = (page, section) => `${`${ZH}${EN}`.repeat(7).slice(0, 780)} item${page}x${section}${page % 200 === 7 && section === 2 ? " 簽章輪替 quorum" : ""}`;

const projects = Array.from({ length: PROJECTS }, (_, index) => {
  const root = join(directory, `project-${index}`);
  mkdirSync(root);
  const id = store.addProject(`Project ${index}`, root).id;
  store.updateProject(id, { status: "tracked" });
  const session = store.finalizeSession({
    projectRoot: root, idempotencyKey: `s${index}`, title: "Source", summary: "Source.",
    workSummary: { outcomes: ["Done"], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: [], verification: { status: "passed" },
  }).session.id;
  store.recordKnowledge({ projectRoot: root, idempotencyKey: `k${index}`, kind: "decision", title: "Template", body: "Template." });
  const page = store.requestKnowledgePageUpdate({ projectRoot: root, slug: "template", title: "Template", question: "What?" }).page.id;
  store.updateKnowledgePage({ pageId: page, sections: [{ heading: "One", content: "One.", sourceSessionIds: [session] }] });
  return { id, session };
});
const db = new DatabaseSync(join(directory, "facts.db"));
db.exec("PRAGMA synchronous = OFF; BEGIN");
/** Copies a project's template row `rows` times with other values; stamps are left for the triggers to give. */
function copies(table, valuesOf) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(({ name }) => name).filter((name) => !["walk_seq", "change_seq", "content_seq"].includes(name));
  const insert = db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`);
  const templates = projects.map(({ id }) => db.prepare(`SELECT * FROM ${table} WHERE project_id = ? LIMIT 1`).get(id));
  for (let index = 0; index < rows; index += 1) {
    const row = { ...templates[index % PROJECTS], ...valuesOf(index) };
    insert.run(...columns.map((name) => row[name]));
  }
}
copies("knowledge_pages", (page) => ({
  id: `page-${page}`, slug: `page-${page}`, title: `Page ${page} 說明`,
  updated_at: new Date(Date.UTC(2030, 0, 1) + page * 60_000).toISOString(),
  sections_json: JSON.stringify(Array.from({ length: SECTIONS }, (_, section) => ({ heading: `Part ${section}`, content: content(page, section), sourceSessionIds: [projects[page % PROJECTS].session] }))),
}));
copies("knowledge", (item) => ({ id: `knowledge-${item}`, idempotency_key: `copy-${item}`, title: `Rule ${item}`, body: content(item, 2) }));
copies("sessions", (item) => ({ id: `session-${item}`, idempotency_key: `copy-${item}`, title: `Session ${item}`, summary: content(item, 2) }));
db.exec("COMMIT");
db.close();

const reads = {
  "pages, rare word": () => searchPages(store.db, "簽章輪替"),
  "pages, rare, no prefilter": () => searchPages(store.db, "簽章輪替", { prefilter: false }),
  "pages, word in every page": () => searchPages(store.db, "ledger"),
  "pages, no hit": () => searchPages(store.db, "zebrafish"),
  "pages, rare, no budget": () => searchPages(store.db, "簽章輪替", { budget: Infinity }),
  ...(rows > 1000 ? {} : { "pages, every page, no budget": () => searchPages(store.db, "ledger", { budget: Infinity }) }),
  "Session list search (palette)": () => store.listSessionsPage({ query: "簽章輪替", page: 1, pageSize: 5 }),
  "Knowledge list search (palette)": () => store.searchKnowledge({ q: "簽章輪替", pageSize: 5 }),
  "Knowledge page list (panel)": () => store.listKnowledgePages({}),
};
const results = [];
for (const [name, read] of Object.entries(reads)) {
  read();
  const { value, totals } = withReadProbe(store.db, read);
  const times = [];
  const until = performance.now() + 2_000;
  while (times.length < 15 && (times.length < 3 || performance.now() < until)) {
    const start = performance.now();
    read();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  results.push({
    read: name, executions: totals.executions, rows: totals.rows, bytes: totals.bytes, vmSteps: totals.vmSteps,
    ms: Number(times[Math.floor(times.length / 2)].toFixed(1)), worst: Number(times.at(-1).toFixed(1)),
    items: value.items.length, state: value.completeness?.state ?? "-",
  });
}
console.log(`${rows} pages, Knowledge and Sessions each, ${PROJECTS} projects, Node ${process.version}`);
console.table(results);
store.close();
rmSync(directory, { recursive: true, force: true });
