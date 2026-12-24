// One machine: a real store of the built product, a clock and ids the script sets, and short names for the writes the
// scenarios need. Synthetic data only; every folder is under the system temp folder and is deleted at the end.
import crypto from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(process.env.WI_PRODUCT_ROOT ?? join(HERE, "../../.."), "packages/storage/dist");
export const load = (file) => import(pathToFileURL(join(DIST, file)).href);
export const storage = await load("index.js");

const scratch = mkdtempSync(join(tmpdir(), "wi-p30-reminder-facts-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
let folders = 0;
export function folder(name) {
  const path = join(scratch, String((folders += 1)), name);
  mkdirSync(path, { recursive: true });
  return path;
}

let ids = 0;
/** Ids ascend, so a run always gives the same ones. */
crypto.randomUUID = () => `00000000-0000-4000-8000-${(ids += 1).toString(16).padStart(12, "0")}`;
syncBuiltinESMExports();

const MINUTE = 60_000;
let now = Date.UTC(2030, 0, 1, 8);
mock.timers.enable({ apis: ["Date"], now });
/** Each write happens a minute after the last one. */
export const tick = (minutes = 1) => {
  now += minutes * MINUTE;
  mock.timers.setTime(now);
  return new Date(now).toISOString();
};

export function must(result, outcome) {
  if (result?.outcome !== outcome) throw new Error(`Expected ${outcome}, got ${JSON.stringify(result)?.slice(0, 400)}`);
  return result;
}

export const SLUG = "architecture";
let keys = 0;

let template;
/** A new database runs every migration, so an empty one is made once and each machine opens its own copy. */
function emptyDatabase() {
  if (!template) {
    template = join(folder("template"), "work.db");
    const store = new storage.WorkIntelligenceStore(template);
    store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    store.close();
  }
  const path = join(folder("machine"), "work.db");
  copyFileSync(template, path);
  return path;
}

export class Machine {
  constructor({ path = emptyDatabase(), Store = storage.WorkIntelligenceStore } = {}) {
    this.path = path;
    this.store = new Store(path, { backup: { directory: folder("backups") } });
    this.db = this.store.db;
    this.db.exec("PRAGMA synchronous = OFF");
  }

  addProject(name = "Apiary") {
    this.root = folder(name);
    this.projectId = this.store.addProject(name, this.root).id;
    this.store.updateProject(this.projectId, { status: "tracked" });
    return this;
  }

  /** `files: null` leaves the changed files unknown; `at` is the completion time, now by default. */
  session({ files = ["docs/other.md"], at, contradicts, items = [], decisions = [], verified = true, title } = {}) {
    const time = tick();
    const key = `session-${(keys += 1)}`;
    const result = this.store.finalizeSession({
      projectRoot: this.root,
      idempotencyKey: key,
      title: title ?? `Fictional ${key}`,
      summary: "Fictional work.",
      completedAt: at ?? time,
      ...(files === null ? {} : { changedFiles: files }),
      ...(verified ? { verification: { status: "passed" } } : {}),
      ...(contradicts ? { contradictedKnowledgeIds: contradicts } : {}),
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: decisions.map((text) => ({ text, origin: "agent_autonomous" })),
        verification: [],
        nextSteps: items,
      },
    });
    return must(result, "finalized").session.id;
  }

  confirmFiles(sessionId, changedFiles) {
    tick();
    this.store.updateSessionMetadata({ sessionId, changedFiles, changedFilesMode: "replace" });
  }

  rule(appliesTo = ["src/hive/frame.ts"]) {
    tick();
    const input = { projectRoot: this.root, idempotencyKey: `rule-${(keys += 1)}`, kind: "gotcha", appliesTo };
    const result = this.store.recordKnowledge({ ...input, title: "Fictional rule", body: "Fictional rule body." });
    return must(result, "knowledge_recorded").knowledge.id;
  }

  editRule(knowledgeId, change) {
    tick();
    return must(this.store.updateKnowledge({ projectRoot: this.root, knowledgeId, ...change }), "knowledge_updated");
  }

  requestPage(slug = SLUG) {
    tick();
    return this.store.requestKnowledgePageUpdate({ projectRoot: this.root, slug });
  }

  readPage(slug = SLUG) {
    return must(this.store.getKnowledgePageContext({ projectRoot: this.root, slug }), "knowledge_page_context");
  }

  /** Requests, reads and saves the page with these sources, so nothing waits for it. */
  writePage(sources, slug = SLUG) {
    this.requestPage(slug);
    tick();
    const { reviewToken } = this.readPage(slug);
    const sections = [{ heading: "Hive", content: "Fictional rule.", sourceSessionIds: sources }];
    const saved = this.store.saveKnowledgePage({
      projectRoot: this.root,
      slug,
      idempotencyKey: `page-${(keys += 1)}`,
      reviewToken,
      sections,
    });
    if (!saved.outcome.startsWith("knowledge_page")) throw new Error(JSON.stringify(saved).slice(0, 400));
    return this.db.prepare("SELECT id FROM knowledge_pages WHERE project_id = ? AND slug = ?").get(this.projectId, slug)
      .id;
  }

  /** Reads the page and marks everything new it lists as checked. A requested page is reread whole: a mark moves nothing. */
  markPage(slug = SLUG) {
    tick();
    const { reviewToken, sessions } = this.readPage(slug);
    const throughSessionId = sessions.filter(({ reasons }) => reasons?.includes("new")).at(-1).id;
    const mark = { projectRoot: this.root, slug, reviewToken, throughSessionId };
    must(this.store.markKnowledgePageChecked(mark), "knowledge_page_checked");
  }

  editPage(pageId, { title, content = "Fictional rule." }) {
    tick();
    const page = this.db.prepare("SELECT title, version, sections_json FROM knowledge_pages WHERE id = ?").get(pageId);
    const sections = JSON.parse(page.sections_json).map(({ heading, sourceSessionIds }) => ({
      heading,
      content,
      sourceSessionIds,
    }));
    const edited = this.store.updateKnowledgePage({ pageId, title: title ?? page.title, sections });
    if (edited.outcome === "not_found" || edited.outcome === "skipped") throw new Error(JSON.stringify(edited));
  }

  attention(kind, view) {
    const query = { projectId: this.projectId, view, pageSize: 50, ...(kind ? { kind } : {}) };
    return must(this.store.getAttention(query), "attention");
  }

  /** The item of one source, whether it is shown or suppressed. */
  item(kind, sourceId) {
    for (const view of [undefined, "suppressed"]) {
      const found = this.attention(kind, view).items.find((item) => item.sourceId === sourceId);
      if (found) return { ...found, hidden: view === "suppressed" };
    }
    return undefined;
  }

  prefer(kind, sourceId, action = "hide") {
    tick();
    const item = this.item(kind, sourceId);
    if (!item) throw new Error(`No ${kind} reminder to ${action}.`);
    const { sourceRevision } = item;
    const expectedRevision = item.preference.revision;
    const input = { projectId: this.projectId, kind, sourceId, sourceRevision, expectedRevision, action };
    must(this.store.updateAttentionPreference(input), "attention_preference");
  }

  file() {
    return JSON.parse(JSON.stringify(this.store.exportProjectData({ type: "all" })));
  }

  import(bundle, strategy = "newer-wins") {
    tick();
    const result = this.store.importProjectData({ bundle, strategy });
    const conflicts = result.conflicts ?? result.preview?.conflicts;
    if (conflicts?.length) throw new Error(`Import conflicts: ${JSON.stringify(conflicts).slice(0, 400)}`);
    return result;
  }

  /** Another computer that has just imported everything of this one. */
  copy() {
    const other = new Machine();
    other.import(this.file());
    other.root = folder("copy");
    other.projectId = this.projectId;
    other.db.prepare("UPDATE projects SET root_path = ? WHERE id = ?").run(other.root, this.projectId);
    other.store.updateProject(this.projectId, { status: "tracked" });
    return other;
  }

  close() {
    this.store.close();
  }
}
