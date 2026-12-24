// The facts, written through the built store's public methods (`pnpm build` first). A step names its records; ids stay in
// here, so expectations are written by hand as names. A step the product refuses answers false.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";

const directory = mkdtempSync(join(tmpdir(), "p20-issue-repro-"));
process.on("exit", () => rmSync(directory, { recursive: true, force: true }));
const template = join(directory, "template.db");
new WorkIntelligenceStore(template, { backup: { directory: join(directory, "template-backups") } }).close();
let worlds = 0;

/** Every report covers the week of this day; a Session completes on it, `minute` minutes in, unless it gives `day`. */
export const REPORT_DAY = "2026-09-09";
const FACT_TABLES = [
  "projects",
  "sessions",
  "work_events",
  "session_links",
  "void_audit",
  "knowledge_pages",
  "report_summaries",
  "report_synthesis_requests",
];

/** The one refusal that is thrown, not returned: a source outside the report's project, week or live Sessions. */
function accepted(write) {
  try {
    return write();
  } catch (error) {
    if (/sourceSessionIds must belong/.test(error.message)) return undefined;
    throw error;
  }
}

export class World {
  #directory = join(directory, `world-${(worlds += 1)}`);
  #ids = new Map();
  #names = new Map();
  #writes = 0;

  constructor() {
    mkdirSync(this.#directory);
    const file = join(this.#directory, "facts.db");
    copyFileSync(template, file);
    this.store = new WorkIntelligenceStore(file, { backup: { directory: join(this.#directory, "backups") } });
  }

  static of(steps, { strict = true } = {}) {
    const world = new World();
    for (const step of steps)
      if (world.apply(step) === false && strict) {
        world.close();
        throw new Error(`The product refused ${JSON.stringify(step)}.`);
      }
    return world;
  }

  close() {
    this.store.close();
    rmSync(this.#directory, { recursive: true, force: true });
  }

  /** The rows the truth reads, as stored. */
  facts() {
    const db = this.store.databaseHandle;
    return Object.fromEntries(FACT_TABLES.map((table) => [table, db.prepare(`SELECT * FROM ${table}`).all()]));
  }

  idOf(type, name) {
    return this.#ids.get(`${type}:${name}`);
  }

  /** The bare name of a record's id; an id no step made is shown as it is. */
  nameOf(id) {
    return this.#names.get(id) ?? id;
  }

  rootOf(project) {
    return join(this.#directory, `root-${project}`);
  }

  apply(step) {
    this.#writes += 1;
    const done = this[`_${step.op}`](step);
    // Rows are stamped in milliseconds, so the next step starts in a later one: "changed after" is then never a tie.
    const now = Date.now();
    while (Date.now() === now);
    return done;
  }

  _project({ project, status = "tracked" }) {
    if (!this.idOf("project", project)) {
      mkdirSync(this.rootOf(project));
      this.#keep("project", project, this.store.addProject(project, this.rootOf(project)).id);
    }
    this.store.updateProject(this.idOf("project", project), { status });
    return true;
  }

  /** `checked` is `workSummary.verification`, `events` are [type, summary]. */
  _session({
    name,
    project,
    title = `Session ${name}`,
    day = REPORT_DAY,
    minute = 0,
    files = [],
    status = "passed",
    gaps,
    checked = [],
    events,
  }) {
    if (this.idOf("session", name) || !this.idOf("project", project)) return false;
    const completed = Date.parse(`${day}T08:00:00.000Z`) + minute * 60_000;
    // Events a second apart, in the order given: "first" and "later" are then facts, not a tie of ids.
    const at = ([type, summary], index) => ({
      type,
      summary,
      occurredAt: new Date(completed - (events.length - index) * 1000).toISOString(),
    });
    const result = this.store.finalizeSession({
      projectRoot: this.rootOf(project),
      idempotencyKey: name,
      title,
      summary: "Synthetic.",
      completedAt: new Date(completed).toISOString(),
      workSummary: { outcomes: [], scope: [], decisions: [], verification: checked, nextSteps: [] },
      changedFiles: files,
      verification: { status, ...(gaps ? { gaps } : {}) },
      ...(events ? { events: events.map(at) } : {}),
    });
    return result.outcome === "finalized" && this.#keep("session", name, result.session.id);
  }

  /** Keeps the earlier title in a note of the server's own, written now. */
  _retitle({ session, title }) {
    const sessionId = this.idOf("session", session);
    return Boolean(sessionId) && this.store.updateSessionTitle({ sessionId, title }).outcome === "title_updated";
  }

  _verify({ session, status, gaps }) {
    const id = this.idOf("session", session);
    if (!id) return false;
    return Boolean(this.store.updateSessionVerification(id, { status, ...(gaps ? { gaps } : {}) }));
  }

  _void({ session, voided = true }) {
    const sessionId = this.idOf("session", session);
    if (!sessionId) return false;
    return this.store.setSessionVoid({ sessionId, voided, reason: "Synthetic." }).outcome === "session_void_updated";
  }

  _delete({ session }) {
    const id = this.idOf("session", session);
    return Boolean(id) && this._void({ session }) && this.store.deleteSession(id).outcome === "session_deleted";
  }

  _link({ from, to }) {
    const [sessionId, relatedSessionId] = [this.idOf("session", from), this.idOf("session", to)];
    if (!sessionId || !relatedSessionId || sessionId === relatedSessionId) return false;
    const result = this.store.linkSessions({ sessionId, relatedSessionId, relation: "related", linked: true });
    return result.outcome === "session_link_updated";
  }

  /** `sections` are [heading, content, session names]; a page saved again has a new version. */
  _page({ page, project, title = `Page ${page}`, sections }) {
    if (!this.idOf("project", project)) return false;
    const sources = sections.map(([, , names = []]) => names.map((name) => this.idOf("session", name)));
    if (sources.flat().includes(undefined)) return false;
    const target = { projectRoot: this.rootOf(project), slug: page };
    if (!this.idOf("page", `${project}/${page}`))
      this.store.requestKnowledgePageUpdate({ ...target, title, question: "What holds here?" });
    // Saved from a read, as an Agent does: without its token the page cannot say which source changed later.
    const { reviewToken } = this.store.getKnowledgePageContext(target);
    const saved = this.store.saveKnowledgePage({
      ...target,
      reviewToken,
      idempotencyKey: `page-${this.#writes}`,
      sections: sections.map(([heading, content], index) => ({ heading, content, sourceSessionIds: sources[index] })),
    });
    return saved.outcome === "knowledge_page_saved" && this.#keep("page", `${project}/${page}`, saved.page.id);
  }

  /** A page asked for and never written: it has a title and no version. */
  _emptyPage({ page, project, title }) {
    if (!this.idOf("project", project)) return false;
    const target = { projectRoot: this.rootOf(project), slug: page };
    const asked = this.store.requestKnowledgePageUpdate({ ...target, title, question: "What holds here?" });
    return Boolean(asked.page) && this.#keep("page", `${project}/${page}`, asked.page.id);
  }

  _deletePage({ page }) {
    const id = this.idOf("page", page);
    return Boolean(id) && this.store.deleteKnowledgePage(id).outcome === "knowledge_page_deleted";
  }

  /**
   * `blocks` are [section, session names]; `listed` are sources only the report's own list names. `during` runs between
   * the Agent's first read of the context and the save. Without a project the report covers all of them. `unread` saves
   * without that read, so the request has no start time.
   */
  _report({ name, project, blocks, listed = [], during = [], unread = false }) {
    const names = [...new Set([...blocks.flatMap(([, sources]) => sources), ...listed])];
    const ids = names.map((session) => this.idOf("session", session));
    if (this.idOf("report", name) || ids.includes(undefined) || (project && !this.idOf("project", project)))
      return false;
    const asked = this.store.createReportSynthesisRequest({
      period: "week",
      date: REPORT_DAY,
      timeZone: "UTC",
      ...(project ? { projectId: this.idOf("project", project) } : {}),
    });
    if (asked.outcome !== "report_synthesis_request") return false;
    if (!unread) this.store.getReportSynthesisContext({ requestId: asked.request.id });
    const now = Date.now();
    while (Date.now() === now);
    for (const step of during) if (this.apply(step) === false) return false;
    const sections = { highlights: [], risks: [], decisions: [], nextSteps: [] };
    for (const [section, sources] of blocks)
      sections[section].push({
        title: "Synthetic",
        detail: "Synthetic.",
        sourceSessionIds: sources.map((session) => this.idOf("session", session)),
      });
    const saved = accepted(() =>
      this.store.saveReportSummary({
      requestId: asked.request.id,
      title: `Report ${name}`,
      executiveSummary: "Synthetic.",
      ...sections,
      sourceSessionIds: ids,
      generatedByAgent: "fixture",
      promptVersion: "fixture-v1",
    }),
    );
    return saved?.outcome === "report_summary_saved" && this.#keep("report", name, saved.summary.id);
  }

  /** Runs `step` in the very millisecond from which `report` counts changes: the clock is held there while it writes. */
  _atStart({ report, step }) {
    const { since } = this.store.databaseHandle
      .prepare(
        `SELECT COALESCE(r.started_at, r.requested_at) AS since FROM report_summaries s
         JOIN report_synthesis_requests r ON r.id = s.request_id WHERE s.id = ?`,
      )
      .get(this.idOf("report", report));
    const instant = Date.parse(since);
    const Real = globalThis.Date;
    globalThis.Date = class extends Real {
      constructor(...parts) {
        super(...(parts.length > 0 ? parts : [instant]));
      }
      static now() {
        return instant;
      }
    };
    try {
      return this[`_${step.op}`](step);
    } finally {
      globalThis.Date = Real;
    }
  }

  #keep(type, name, id) {
    this.#ids.set(`${type}:${name}`, id);
    this.#names.set(id, name);
    return true;
  }
}
