// Writes the files of `release-1.7.36.json`: one Knowledge page saved on computers whose clocks disagree, each saved and
// exported by a built release through its public API. Synthetic data only.
//
//   git worktree add --detach <release> v1.7.36
//   pnpm --dir <release> install --frozen-lockfile
//   for each of core, project-policy, shared, schema, storage: pnpm --dir <release>/packages/<name> build
//   node tests/fixtures/page-order/seed.mjs <release> tests/fixtures/page-order/release-1.7.36.json
//
// O is the opening. A is saved over O at 12:00. B is saved over A on a computer whose clock says 08:00. C is saved over O
// apart, at 10:00. `BC` and `CB` are what the release makes of B's and C's computer once each took the other's file: it
// gives the versions new numbers by their time.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";

const [release, exportPath] = process.argv.slice(2);
const { WorkIntelligenceStore } = await import(pathToFileURL(join(release, "packages/storage/dist/index.js")).href);

const RealDate = Date;
let now = 0;
globalThis.Date = class extends RealDate {
  constructor(...args) {
    super(...(args.length === 0 ? [now] : args));
  }
  static now() {
    return now;
  }
};
const at = (hour) => (now = RealDate.UTC(2026, 0, 5, hour));

function must(result, outcome) {
  if (result?.outcome !== outcome) throw new Error(`expected ${outcome}, got ${JSON.stringify(result)}`);
  return result;
}

const copy = (value) => JSON.parse(JSON.stringify(value));
const root = join("/", "synthetic", "orchard");
const slug = "gates";
let projectId;
let sessionId;
let pageId;

function computer(file) {
  const store = new WorkIntelligenceStore(":memory:");
  if (file) store.importProjectData({ bundle: copy(file) });
  else projectId = store.addProject("Synthetic orchard", root).id;
  store.updateProject(projectId, { status: "tracked" });
  return store;
}
const fileOf = (store) => copy(store.exportProjectData({ type: "project", projectId }));
const take = (store, file) => store.importProjectData({ bundle: copy(file), strategy: "newer-wins" });
function saved(store, hour, baseVersion, content) {
  at(hour);
  const sections = [{ heading: "Gate", content, sourceSessionIds: [sessionId] }];
  must(store.updateKnowledgePage({ pageId, baseVersion, sections }), "knowledge_page_updated");
}

at(6);
const first = computer();
sessionId = must(
  first.finalizeSession({
    projectRoot: root,
    idempotencyKey: "gates",
    title: "Gates",
    summary: "Looked at the gates.",
  }),
  "finalized",
).session.id;
at(7);
must(
  first.requestKnowledgePageUpdate({ projectRoot: root, slug, title: "Gates", question: "Do they swing?" }),
  "knowledge_page_update_requested",
);
const opening = [{ heading: "Gate", content: "O", sourceSessionIds: [sessionId] }];
const save = { projectRoot: root, slug, idempotencyKey: "opening", sections: opening };
pageId = must(first.saveKnowledgePage(save), "knowledge_page_saved").page.id;
const files = { O: fileOf(first) };

const apart = computer(files.O);
saved(first, 12, 1, "A");
files.A = fileOf(first);
const slow = computer(files.A);
saved(slow, 8, 2, "B");
files.B = fileOf(slow);
saved(apart, 10, 1, "C");
files.C = fileOf(apart);

at(13);
take(slow, files.C);
files.BC = fileOf(slow);
take(apart, files.B);
files.CB = fileOf(apart);
writeFileSync(exportPath, `${JSON.stringify(files, null, 1)}\n`);
