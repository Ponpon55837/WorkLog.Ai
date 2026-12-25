// The two built products (the base commit and the base with prototype.patch), one clock and one id sequence for both, and
// short names for the writes. Synthetic data only; every folder is under the system temp folder and deleted at the end.
//   WI_BASE_ROOT   a built checkout of the base commit
//   WI_PATCHED_ROOT  the same with prototype.patch applied and built
import crypto from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { mock } from "node:test";
import { pathToFileURL } from "node:url";
import { MUTANTS } from "./mutants.mjs";

export const mutant = process.env.MUTANT ? MUTANTS[process.env.MUTANT] : undefined;
if (process.env.MUTANT && !mutant) throw new Error(`Unknown mutant ${process.env.MUTANT}`);
let replaced = 0;
if (mutant)
  registerHooks({
    load(url, context, next) {
      const loaded = next(url, context);
      const edits = mutant.edits.filter(
        ({ file }) => url.includes("/packages/storage/dist/") && url.endsWith(`/${file}`),
      );
      if (edits.length === 0 || !url.startsWith(pathToFileURL(process.env.WI_PATCHED_ROOT).href)) return loaded;
      let source = String(loaded.source);
      for (const { from, to } of edits) {
        if (source.split(from).length !== 2)
          throw new Error(`Mutant text found ${source.split(from).length - 1} times: ${from}`);
        source = source.replace(from, () => to);
        replaced += 1;
      }
      return { ...loaded, source };
    },
  });

const load = (root) => import(pathToFileURL(join(root, "packages/storage/dist/index.js")).href);
export const base = await load(process.env.WI_BASE_ROOT);
export const patched = await load(process.env.WI_PATCHED_ROOT);
if (mutant && replaced !== mutant.edits.length) throw new Error("The mutant did not reach the product.");

const scratch = mkdtempSync(join(tmpdir(), "wi-p3-reminder-upgrade-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
let folders = 0;
export function folder(name) {
  const path = join(scratch, String((folders += 1)), name);
  mkdirSync(path, { recursive: true });
  return path;
}

// Ids whose order is not their age: an id that sorts last must not stand for the newest record.
let ids = 0;
crypto.randomUUID = () => {
  ids += 1;
  const head = ((ids * 2654435761) % 2 ** 32).toString(16).padStart(8, "0");
  return `${head}-0000-4000-8000-${ids.toString(16).padStart(12, "0")}`;
};
syncBuiltinESMExports();

let now = Date.UTC(2030, 0, 1, 8);
mock.timers.enable({ apis: ["Date"], now });
export const tick = (seconds = 1) => {
  now += seconds * 1000;
  mock.timers.setTime(now);
  return now;
};
export const DAY = 86_400;

const empties = new Map();
/** A new database runs every migration, so an empty one of each product is made once and copied. */
export function open(product, path) {
  if (!existsSync(path)) {
    if (!empties.has(product)) {
      const empty = join(folder("empty"), "work.db");
      const store = new product.WorkIntelligenceStore(empty, { backup: { directory: folder("backups") } });
      store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      store.close();
      empties.set(product, empty);
    }
    copyFileSync(empties.get(product), path);
  }
  const store = new product.WorkIntelligenceStore(path, { backup: { directory: folder("backups") } });
  store.db.exec("PRAGMA synchronous = OFF");
  return store;
}

export function must(result, ...outcomes) {
  if (!outcomes.includes(result?.outcome))
    throw new Error(`Expected ${outcomes}, got ${JSON.stringify(result)?.slice(0, 400)}`);
  return result;
}

let keys = 0;
const FRAME = "src/hive/frame.ts";
const SLUG = "architecture";

/** One project's writes. `store` is replaced when the database is opened by the other product. */
export class Project {
  constructor(store, name) {
    this.store = store;
    this.root = folder(name);
    this.id = store.addProject(name, this.root).id;
    store.updateProject(this.id, { status: "tracked" });
  }

  session({ files = ["docs/other.md"], contradicts, items = [], decisions = [], verified = true } = {}) {
    const completedAt = new Date(tick()).toISOString();
    const key = `session-${(keys += 1)}`;
    const result = this.store.finalizeSession({
      projectRoot: this.root,
      idempotencyKey: key,
      title: `Fictional ${key}`,
      summary: "Fictional work.",
      completedAt,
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

  retitle(sessionId) {
    tick();
    this.store.updateSessionTitle({ sessionId, title: `Fictional title ${(keys += 1)}` });
  }

  void(sessionId, voided) {
    tick();
    this.store.setSessionVoid({ sessionId, voided, ...(voided ? { reason: "Fictional reason." } : {}) });
    const row = this.store.db.prepare("SELECT voided_at FROM sessions WHERE id = ?").get(sessionId);
    if ((row.voided_at !== null) !== voided) throw new Error("The void did not happen.");
  }

  rule() {
    tick();
    const input = { projectRoot: this.root, idempotencyKey: `rule-${(keys += 1)}`, kind: "gotcha", appliesTo: [FRAME] };
    const result = this.store.recordKnowledge({ ...input, title: "Fictional rule", body: "Fictional rule body." });
    return must(result, "knowledge_recorded").knowledge.id;
  }

  editRule(knowledgeId) {
    tick();
    const body = `Fictional body ${(keys += 1)}.`;
    must(this.store.updateKnowledge({ projectRoot: this.root, knowledgeId, body }), "knowledge_updated");
  }

  writePage(sources) {
    tick();
    this.store.requestKnowledgePageUpdate({ projectRoot: this.root, slug: SLUG });
    tick();
    const { reviewToken } = must(
      this.store.getKnowledgePageContext({ projectRoot: this.root, slug: SLUG }),
      "knowledge_page_context",
    );
    const saved = this.store.saveKnowledgePage({
      projectRoot: this.root,
      slug: SLUG,
      idempotencyKey: `page-${(keys += 1)}`,
      reviewToken,
      sections: [{ heading: "Hive", content: "Fictional rule.", sourceSessionIds: sources }],
    });
    if (!saved.outcome.startsWith("knowledge_page")) throw new Error(JSON.stringify(saved).slice(0, 400));
    return this.store.db.prepare("SELECT id FROM knowledge_pages WHERE project_id = ?").get(this.id).id;
  }

  requestPage() {
    tick();
    this.store.requestKnowledgePageUpdate({ projectRoot: this.root, slug: SLUG });
  }

  editPage(pageId) {
    tick();
    const page = this.store.db.prepare("SELECT title, sections_json FROM knowledge_pages WHERE id = ?").get(pageId);
    const sections = JSON.parse(page.sections_json).map(({ heading, sourceSessionIds }) => ({
      heading,
      content: `Fictional content ${(keys += 1)}.`,
      sourceSessionIds,
    }));
    const edited = this.store.updateKnowledgePage({ pageId, title: page.title, sections });
    if (edited.outcome === "not_found" || edited.outcome === "skipped") throw new Error(JSON.stringify(edited));
  }

  item(kind, sourceId) {
    for (const view of [undefined, "suppressed"]) {
      const result = this.store.getAttention({ projectId: this.id, kind, view, pageSize: 50 });
      const found = must(result, "attention").items.find((item) => item.sourceId === sourceId);
      if (found) return { ...found, hidden: view === "suppressed" };
    }
    return undefined;
  }

  prefer(kind, sourceId, action) {
    tick();
    const { sourceRevision, preference } = this.item(kind, sourceId);
    const input = { projectId: this.id, kind, sourceId, sourceRevision, expectedRevision: preference.revision, action };
    must(this.store.updateAttentionPreference(input), "attention_preference");
  }

  export() {
    return JSON.parse(JSON.stringify(this.store.exportProjectData({ type: "project", projectId: this.id })));
  }

  import(bundle) {
    tick();
    const result = this.store.importProjectData({ bundle, strategy: "newer-wins" });
    const conflicts = result.conflicts ?? result.preview?.conflicts;
    if (conflicts?.length) throw new Error(`Import conflicts: ${JSON.stringify(conflicts).slice(0, 400)}`);
  }
}
export { FRAME };
