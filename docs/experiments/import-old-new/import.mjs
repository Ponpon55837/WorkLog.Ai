// What importing Sessions costs: preview ms, import ms and peak resident MB, on the built packages of one checkout.
// node docs/experiments/import-old-new/import.mjs <checkout> <Sessions> <new|same|newer>
import { performance } from "node:perf_hooks";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [repo, n, scenario] = [process.argv[2], Number(process.argv[3]), process.argv[4]];
const { WorkIntelligenceStore } = await import(pathToFileURL(join(repo, "packages/storage/dist/index.js")).href);
const dir = mkdtempSync(join(tmpdir(), "wi-on-"));
const root = join(dir, "p");
mkdirSync(root);
const src = new WorkIntelligenceStore(":memory:");
const p = src.addProject("Fictional", root);
src.updateProject(p.id, { status: "tracked" });
src.finalizeSession({
  projectRoot: root,
  idempotencyKey: "k",
  title: "T",
  summary: "Fictional summary of one Session. ".repeat(8),
  workSummary: { outcomes: ["One outcome."], scope: ["src"], decisions: [], verification: ["Checked."], nextSteps: [] },
  verification: { status: "passed" },
});
const bundle = src.exportProjectData({ projectIds: [p.id] });
const base = bundle.tables.sessions[0];
for (const t of Object.keys(bundle.tables)) if (!["projects", "sessions"].includes(t)) bundle.tables[t] = [];
bundle.tables.sessions = Array.from({ length: n }, (_, i) => ({
  ...base,
  id: `s-${String(i).padStart(6, "0")}`,
  idempotency_key: `k-${i}`,
  title: `Session ${i}`,
}));
const store = new WorkIntelligenceStore(join(dir, "w.db"));
if (scenario !== "new") store.importProjectData({ bundle });
if (scenario === "newer") {
  const at = new Date(Date.now() + 6e4).toISOString();
  for (const r of bundle.tables.sessions) {
    r.title += " later";
    r.updated_at = at;
    if ("content_updated_at" in r) r.content_updated_at = at;
    if (typeof r.vv === "string") {
      const v = JSON.parse(r.vv);
      v[Object.keys(v)[0]] += 1;
      r.vv = JSON.stringify(v);
    }
  }
}
const input = { bundle, strategy: "newer-wins" };
let s = performance.now();
const preview = store.previewProjectDataImport(input);
const a = performance.now() - s;
s = performance.now();
const r = store.importProjectData({ ...input, expectedPlanDigest: preview.planDigest });
const b = performance.now() - s;
const titles = store.databaseHandle
  .prepare("SELECT count(*) n FROM sessions WHERE title LIKE ?")
  .get(scenario === "newer" ? "% later" : "Session %").n;
if (titles !== n) throw new Error(`rows ${titles}`);
console.log(
  [n, scenario, a.toFixed(0), b.toFixed(0), (process.resourceUsage().maxRSS / 1024).toFixed(0), r.changed].join("\t"),
);
store.close();
src.close();
rmSync(dir, { recursive: true, force: true });
