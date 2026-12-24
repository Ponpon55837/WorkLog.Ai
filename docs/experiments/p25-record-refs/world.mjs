// Facts written through the built store, beside the experiment's projection table. `sql*` steps write SQL: states only
// an import, an older version or damage leaves. Rows are picked in rowid order, so a seed repeats its choices.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { isProjectionCurrent, runProjectionSlice } from "../../../packages/storage/dist/projector/projector.js";
import { complete, DDL, recordRefs } from "./projection.mjs";
import { difference } from "./truth.mjs";

const directory = mkdtempSync(join(tmpdir(), "p25-record-refs-"));
process.on("exit", () => rmSync(directory, { recursive: true, force: true }));
const template = join(directory, "template.db");
{
  const store = new WorkIntelligenceStore(template);
  store.db.exec(DDL);
  store.close();
}
let made = 0;

export const COMPLETED_AT = "2026-09-10T12:00:00.000Z";
const FRAMEWORK = { runProjectionSlice, isProjectionCurrent };

export class World {
  writes = 0;
  constructor({ definition = recordRefs(), framework = FRAMEWORK, schema, roots, complete: reader = complete } = {}) {
    this.directory = join(directory, `world-${(made += 1)}`);
    this.roots = roots ?? join(this.directory, "roots");
    mkdirSync(this.directory, { recursive: true });
    mkdirSync(this.roots, { recursive: true });
    this.file = join(this.directory, "facts.db");
    copyFileSync(template, this.file);
    this.definition = definition;
    this.framework = framework;
    this.reader = reader;
    this.open();
    if (schema) this.db.exec(schema);
  }

  open() {
    this.store = new WorkIntelligenceStore(this.file, { backup: { directory: join(this.directory, "backups") } });
    this.db = this.store.db;
    this.db.exec("PRAGMA synchronous = OFF");
  }
  reopen() {
    this.store.close();
    this.open();
  }
  close() {
    this.store.close();
    rmSync(this.directory, { recursive: true, force: true });
  }

  all = (sql, ...values) => this.db.prepare(sql).all(...values);
  get = (sql, ...values) => this.db.prepare(sql).get(...values);
  run = (sql, ...values) => this.db.prepare(sql).run(...values);
  key = (name) => `${name}-${(this.writes += 1)}`;

  slice(work, maxEntities = 500) {
    const result = this.framework.runProjectionSlice(this.db, this.definition, work, { maxEntities });
    if (result.busy) throw new Error("a slice found the database busy");
    return result.units;
  }
  get current() {
    return this.framework.isProjectionCurrent(this.db, this.definition);
  }
  /** Runs slices until the projection is current. */
  drain(maxEntities = 500) {
    for (let turn = 0; !this.current; turn += 1) {
      if (turn > 5_000) throw new Error("the projection never becomes current");
      this.slice("changes", maxEntities);
      this.slice("walk", maxEntities);
    }
  }
  /** Whether the answers of one owner type are whole for these projects. */
  complete = (type, projectIds) =>
    this.reader(this.db, this.framework.isProjectionCurrent, this.definition, type, projectIds);
  difference = () => difference(this.db);

  /** The rows of `record_refs` a function's writes change, once the projection has caught up again. */
  refWrites(work) {
    this.drain();
    this.db.exec(`CREATE TEMP TABLE counted (n); INSERT INTO counted VALUES (0);
      CREATE TEMP TRIGGER count_insert AFTER INSERT ON main.record_refs BEGIN UPDATE counted SET n = n + 1; END;
      CREATE TEMP TRIGGER count_update AFTER UPDATE ON main.record_refs BEGIN UPDATE counted SET n = n + 1; END;
      CREATE TEMP TRIGGER count_delete AFTER DELETE ON main.record_refs BEGIN UPDATE counted SET n = n + 1; END;`);
    try {
      work();
      this.drain();
      return this.get("SELECT n FROM counted").n;
    } finally {
      this.db.exec(
        "DROP TRIGGER count_insert; DROP TRIGGER count_update; DROP TRIGGER count_delete; DROP TABLE counted",
      );
    }
  }

  project(name) {
    const row = this.get("SELECT * FROM projects WHERE name = ?", name);
    if (row) return row;
    const root = join(this.roots, name);
    mkdirSync(root, { recursive: true });
    const { id } = this.store.addProject(name, root);
    this.store.updateProject(id, { status: "tracked" });
    return this.get("SELECT * FROM projects WHERE id = ?", id);
  }

  session(project, nextSteps = [], extra = {}) {
    const result = this.store.finalizeSession({
      projectRoot: this.project(project).root_path,
      idempotencyKey: this.key("session"),
      title: "Session",
      summary: "Synthetic.",
      completedAt: COMPLETED_AT,
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
      changedFiles: [],
      verification: { status: "passed" },
      ...extra,
    });
    if (result.outcome !== "finalized") throw new Error(`finalize: ${result.outcome}`);
    return result.session.id;
  }

  nextSteps(sessionId, nextSteps) {
    const workSummary = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps };
    const idempotencyKey = this.key("steps");
    return this.store.updateSessionWorkSummary({ sessionId, idempotencyKey, mode: "replace", workSummary }).outcome;
  }

  sections = (lists) =>
    lists.map(([heading, sourceSessionIds]) => ({ heading, content: `Synthetic ${this.writes}.`, sourceSessionIds }));

  page(project, slug, lists, part = "sections") {
    const { id: projectId, root_path: projectRoot } = this.project(project);
    if (!this.get("SELECT 1 FROM knowledge_pages WHERE project_id = ? AND slug = ?", projectId, slug))
      this.store.requestKnowledgePageUpdate({ projectRoot, slug, title: `Page ${slug}`, question: "What?" });
    // A page that has content is only written with the token of a read.
    const { reviewToken } = this.store.getKnowledgePageContext({ projectRoot, slug });
    const input = {
      projectRoot,
      slug,
      idempotencyKey: this.key("page"),
      [part]: this.sections(lists),
      ...(reviewToken ? { reviewToken } : {}),
    };
    const result = this.store.saveKnowledgePage(input);
    if (result.outcome !== "knowledge_page_saved") throw new Error(`page: ${result.outcome}`);
    return result.page.id;
  }

  report(project, sourceSessionIds) {
    const projectId = project && this.project(project).id;
    const asked = this.store.createReportSynthesisRequest({
      period: "week",
      date: COMPLETED_AT.slice(0, 10),
      ...(projectId ? { projectId } : {}),
    });
    if (asked.outcome !== "report_synthesis_request") throw new Error(`report request: ${asked.outcome}`);
    const block = { title: "Synthetic", detail: "Synthetic.", sourceSessionIds: sourceSessionIds.slice(0, 1) };
    const saved = this.store.saveReportSummary({
      requestId: asked.request.id,
      title: "Report",
      executiveSummary: "Synthetic.",
      highlights: sourceSessionIds.length ? [block] : [],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds,
      generatedByAgent: "fixture",
      promptVersion: "fixture-v1",
    });
    if (saved.outcome !== "report_summary_saved") throw new Error(`report: ${saved.outcome}`);
    return saved.summary.id;
  }

  voided = (sessionId, voided = true) => this.store.setSessionVoid({ sessionId, voided, reason: "Synthetic." }).outcome;
  deleteSession(sessionId) {
    this.voided(sessionId);
    return this.store.deleteSession(sessionId).outcome;
  }
  exported = (project) =>
    JSON.parse(JSON.stringify(this.store.exportProjectData({ type: "project", projectId: this.project(project).id })));
  imported = (bundle) => this.store.importProjectData({ bundle, remap: [] });
}
