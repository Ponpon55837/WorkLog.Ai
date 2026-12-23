// The facts, written through the built store (`pnpm build` first). Every driver shares it, so a driver only adds a
// projection. `raw` and `moveSession` write SQL: they make states only an import, an older version or damage leaves.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";

const directory = mkdtempSync(join(tmpdir(), "p20-record-refs-"));
process.on("exit", () => rmSync(directory, { recursive: true, force: true }));
const template = join(directory, "template.db");
new WorkIntelligenceStore(template, { backup: { directory: join(directory, "template-backups") } }).close();
let worlds = 0;

/** A Session completes on a day of this month: confirmations and cleanup evidence need a later one. */
const dayOf = (day) => `2026-09-${String(day).padStart(2, "0")}T12:00:00.000Z`;
const COMPLETED_AT = dayOf(10);
/** Name type -> table; a name is `type:name`, as in `session:a`. */
export const TABLE_OF = {
  session: "sessions",
  knowledge: "knowledge",
  knowledge_page: "knowledge_pages",
  report: "report_summaries",
  candidate: "knowledge_candidates",
};
const DEFAULT_DAY = 10;
const FACT_TABLES = [
  "projects",
  "sessions",
  "session_links",
  "knowledge",
  "knowledge_pages",
  "knowledge_page_versions",
  "report_summaries",
  "knowledge_candidates",
  "knowledge_feedback",
  "outstanding_items",
  "outstanding_item_events",
  "outstanding_cleanup_proposal_evidence",
];

export class World {
  #directory = join(directory, `world-${(worlds += 1)}`);
  /** Shared by the computers of one scenario: names to row ids, the exported files, and the peers themselves. */
  #shared;
  #computer;
  #writes = 0;

  constructor(shared = { ids: new Map(), files: new Map(), peers: new Map(), roots: this.#directory }, computer = "") {
    this.#shared = shared;
    this.#computer = computer;
    mkdirSync(this.#directory);
    const file = join(this.#directory, "facts.db");
    copyFileSync(template, file);
    this.store = new WorkIntelligenceStore(file, { backup: { directory: join(this.#directory, "backups") } });
    this.db = this.store.db;
  }

  close() {
    if (this.#computer === "") for (const peer of this.#shared.peers.values()) peer.close();
    this.store.close();
    rmSync(this.#directory, { recursive: true, force: true });
  }

  /** The rows the truth reads, as stored. */
  facts() {
    return Object.fromEntries(FACT_TABLES.map((table) => [table, this.db.prepare(`SELECT * FROM ${table}`).all()]));
  }

  idOf(name) {
    return this.#shared.ids.get(name);
  }

  /** `type:name` of a row id, for messages and hand-written expectations. */
  nameOf(type, id) {
    if (type === "issue") return `issue:${id}`;
    if (type === "session_link") {
      const row = this.db.prepare("SELECT * FROM session_links WHERE id = ?").get(id);
      return `session_link:${row && `${this.#bare(row.session_id)}>${this.#bare(row.related_session_id)}`}`;
    }
    if (type === "item_event") {
      const sql = `SELECT i.text, e.to_status FROM outstanding_item_events e
        JOIN outstanding_items i ON i.id = e.item_id WHERE e.id = ?`;
      const row = this.db.prepare(sql).get(id);
      return `item_event:${row && `${row.text} ${row.to_status}`}`;
    }
    if (type === "cleanup_evidence") {
      const sql = `SELECT ri.text FROM outstanding_cleanup_proposal_evidence e
        JOIN outstanding_cleanup_proposals p ON p.id = e.proposal_id
        JOIN outstanding_cleanup_request_items ri ON ri.id = p.request_item_id WHERE e.id = ?`;
      return `cleanup_evidence:${this.db.prepare(sql).get(id)?.text}`;
    }
    if (type === "outstanding_item")
      return `outstanding_item:${this.db.prepare("SELECT text FROM outstanding_items WHERE id = ?").get(id)?.text}`;
    if (type === "feedback") {
      const row = this.db.prepare("SELECT * FROM knowledge_feedback WHERE id = ?").get(id);
      return `feedback:${row && `${row.kind} ${this.#bare(row.knowledge_id)}`}`;
    }
    return `${type}:${this.#bare(id)}`;
  }

  projectName(id) {
    return id === null ? "none" : (this.db.prepare("SELECT name FROM projects WHERE id = ?").get(id)?.name ?? "gone");
  }

  /** Writes one fact: "done", or "skipped" when the product refuses it or a name is not there (random sequences). */
  apply(step) {
    this.#writes += 1;
    return this[`_${step.op}`](step) === false ? "skipped" : "done";
  }

  _on({ computer, step }) {
    const { peers } = this.#shared;
    if (!peers.has(computer)) peers.set(computer, new World(this.#shared, computer));
    return peers.get(computer).apply(step) === "done";
  }

  _project({ project, status = "tracked" }) {
    let row = this.#project(project);
    if (!row) {
      const root = join(this.#shared.roots, `root-${project}`);
      mkdirSync(root, { recursive: true });
      row = this.store.addProject(project, root);
    }
    this.store.updateProject(row.id, { status });
  }

  _deleteProject({ project }) {
    const row = this.#project(project);
    return Boolean(row) && this.store.deleteProject(row.id, project).outcome === "project_deleted";
  }

  /** `continues`, `applies` and `resolves` (item texts) make it a finalize that also writes those references. */
  _session({ name, project, nextSteps = [], day = DEFAULT_DAY, continues, applies = [], resolves = [] }) {
    if (this.#row("session", name) || !this.#project(project)) return false;
    const result = this.store.finalizeSession({
      projectRoot: this.#project(project).root_path,
      idempotencyKey: `${name}-${this.#writes}`,
      title: `Session ${name}`,
      summary: "Synthetic.",
      completedAt: dayOf(day),
      ...(continues ? { parentSessionId: this.idOf(`session:${continues}`) } : {}),
      ...(applies.length > 0 ? { appliedKnowledgeIds: applies.map((each) => this.idOf(`knowledge:${each}`)) } : {}),
      ...(resolves.length > 0 ? { resolvedOutstandingItemIds: this.#pendingItems(resolves) } : {}),
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
      changedFiles: [],
      verification: { status: "passed" },
    });
    return result.outcome === "finalized" && this.#keep(`session:${name}`, result.session.id);
  }

  _nextSteps({ session, texts }) {
    const row = this.#row("session", session);
    if (!row) return false;
    const workSummary = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: texts };
    const input = { sessionId: row.id, idempotencyKey: `steps-${this.#writes}`, mode: "replace", workSummary };
    return this.store.updateSessionWorkSummary(input).outcome.includes("updated");
  }

  /** The Session closes pending items: `resolved` become completed, `superseded` not_needed. */
  _resolve({ session, resolved = [], superseded = [] }) {
    const row = this.#row("session", session);
    const [done, dropped] = [this.#pendingItems(resolved), this.#pendingItems(superseded)];
    if (!row || done.length + dropped.length === 0) return false;
    const result = this.store.resolveOutstandingItems({
      sessionId: row.id,
      ...(done.length > 0 ? { resolvedOutstandingItemIds: done } : {}),
      ...(dropped.length > 0 ? { supersededOutstandingItemIds: dropped } : {}),
    });
    // The product answers "resolved" also when it took no item (a Session that is not later than the source).
    const closed = this.db.prepare("SELECT 1 FROM outstanding_items WHERE id = ? AND status <> 'pending'");
    return result.outcome === "outstanding_items_resolved" && [...done, ...dropped].some((id) => closed.get(id));
  }

  _reopen({ text }) {
    const row = this.db.prepare("SELECT id FROM outstanding_items WHERE text = ? AND status <> 'pending'").get(text);
    return Boolean(row) && this.store.updateOutstandingItemStatus(row.id, "pending").outcome !== "not_found";
  }

  /** An Agent's cleanup verdict on one pending item, with the Sessions it gives as evidence. */
  _cleanup({ project, text, evidence }) {
    const root = this.#project(project)?.root_path;
    const [itemId] = this.#pendingItems([text], this.#project(project)?.id);
    if (!root || !itemId || evidence.some((name) => !this.#row("session", name))) return false;
    const asked = this.store.requestOutstandingCleanup({ projectRoot: root });
    if (!asked.request) return false;
    const result = this.store.submitOutstandingCleanupProposals({
      requestId: asked.request.id,
      idempotencyKey: `cleanup-${this.#writes}`,
      examinedItemIds: [itemId],
      proposals: [
        {
          itemId,
          status: "completed",
          reason: "Synthetic.",
          evidenceSessionIds: evidence.map((name) => this.idOf(`session:${name}`)),
        },
      ],
    });
    const done = result.outcome === "outstanding_cleanup_proposals_submitted";
    // A request with items left over would refuse the next one.
    this.store.cancelOutstandingCleanupRequest(asked.request.id);
    return done;
  }

  _void({ session, voided = true }) {
    const row = this.#row("session", session);
    if (!row) return false;
    return (
      this.store.setSessionVoid({ sessionId: row.id, voided, reason: "Synthetic." }).outcome === "session_void_updated"
    );
  }

  _deleteSession({ session }) {
    if (!this.#row("session", session) || this._void({ session }) === false) return false;
    return this.store.deleteSession(this.idOf(`session:${session}`)).outcome === "session_deleted";
  }

  _link({ from, to, relation = "related", linked = true }) {
    const [left, right] = [this.#row("session", from), this.#row("session", to)];
    if (!left || !right || left.id === right.id) return false;
    const input = { sessionId: left.id, relatedSessionId: right.id, relation, linked };
    return this.store.linkSessions(input).outcome === "session_link_updated";
  }

  /** SQL: moves one end of a stored link; the product only removes a link and writes another. */
  _rewireLink({
    nth,
    from = this.#endOfLink(nth, "session_id"),
    to = this.#endOfLink(nth, "related_session_id"),
    ...end
  }) {
    const [newFrom, newTo] = [end.newFrom ?? from, end.newTo ?? to];
    const [a, b, c, d] = [from, to, newFrom, newTo].map((name) => this.idOf(`session:${name}`));
    if (!a || !b || !this.#row("session", newFrom) || !this.#row("session", newTo) || c === d) return false;
    const taken = this.db.prepare("SELECT 1 FROM session_links WHERE session_id = ? AND related_session_id = ?");
    if ((a !== c || b !== d) && taken.get(c, d)) return false;
    const sql =
      "UPDATE session_links SET session_id = ?, related_session_id = ? WHERE session_id = ? AND related_session_id = ?";
    return this.db.prepare(sql).run(c, d, a, b).changes > 0;
  }

  _knowledge({ name, project, session, supersedes }) {
    if (this.#row("knowledge", name) || !this.#project(project)) return false;
    const result = this.store.recordKnowledge({
      projectRoot: this.#project(project).root_path,
      idempotencyKey: `${name}-${this.#writes}`,
      kind: "gotcha",
      title: `Knowledge ${name}`,
      body: "Synthetic.",
      ...(session ? { sessionId: this.idOf(`session:${session}`) } : {}),
      ...(supersedes ? { supersedesId: this.idOf(`knowledge:${supersedes}`) } : {}),
    });
    return result.outcome === "knowledge_recorded" && this.#keep(`knowledge:${name}`, result.knowledge.id);
  }

  _knowledgeStatus({ knowledge, status }) {
    const row = this.#row("knowledge", knowledge);
    if (!row) return false;
    const projectRoot = this.#root(row.project_id);
    return this.store.updateKnowledge({ projectRoot, knowledgeId: row.id, status }).outcome === "knowledge_updated";
  }

  _feedback({ session, knowledge, kind = "applied" }) {
    const [from, about] = [this.#row("session", session), this.#row("knowledge", knowledge)];
    if (!from || !about) return false;
    const input = { sessionId: from.id, [`${kind}KnowledgeIds`]: [about.id] };
    return this.store.updateSessionMetadata(input).outcome === "updated";
  }

  /** SQL: the product reverses only a `manual_confirm`, which names no Session. */
  _reverseFeedback({ session, knowledge }) {
    const ids = [this.idOf(`session:${session}`), this.idOf(`knowledge:${knowledge}`)];
    const reverse = "UPDATE knowledge_feedback SET reversed_at = ? WHERE session_id = ? AND knowledge_id = ?";
    return this.db.prepare(reverse).run(COMPLETED_AT, ...ids).changes > 0;
  }

  /** `sections` are [heading, session names]. */
  _page({ page, project, sections }) {
    const projectRoot = this.#project(project)?.root_path;
    if (!projectRoot || sections.some(([, sources]) => sources.some((name) => !this.idOf(`session:${name}`))))
      return false;
    if (!this.#row("knowledge_page", page))
      this.store.requestKnowledgePageUpdate({ projectRoot, slug: page, title: `Page ${page}`, question: "What?" });
    const saved = this.store.saveKnowledgePage({
      projectRoot,
      slug: page,
      idempotencyKey: `${page}-${this.#writes}`,
      sections: sections.map(([heading, sources]) => ({
        heading,
        content: "Synthetic.",
        sourceSessionIds: sources.map((name) => this.idOf(`session:${name}`)),
      })),
    });
    return saved.outcome === "knowledge_page_saved" && this.#keep(`knowledge_page:${page}`, saved.page.id);
  }

  _deletePage({ page }) {
    const row = this.#row("knowledge_page", page);
    return Boolean(row) && this.store.deleteKnowledgePage(row.id).outcome === "knowledge_page_deleted";
  }

  /** `blocks` are [section, session names]; without a project the report covers all of them. */
  _report({ name, project, sources, blocks = [] }) {
    const projectId = project && this.#project(project)?.id;
    if (this.#row("report", name) || (project && !projectId)) return false;
    const rows = sources.map((source) => this.#row("session", source));
    if (rows.some((row) => !row || row.voided_at || (projectId && row.project_id !== projectId))) return false;
    const requested = this.store.createReportSynthesisRequest({
      period: "week",
      date: COMPLETED_AT.slice(0, 10),
      ...(projectId ? { projectId } : {}),
    });
    const sections = { highlights: [], risks: [], decisions: [], nextSteps: [] };
    for (const [section, names] of blocks)
      (sections[section] ??= []).push({
        title: "Synthetic",
        detail: "Synthetic.",
        sourceSessionIds: names.map((source) => this.idOf(`session:${source}`)),
      });
    if (requested.outcome !== "report_synthesis_request") return false;
    const saved = this.store.saveReportSummary({
      requestId: requested.request.id,
      title: `Report ${name}`,
      executiveSummary: "Synthetic.",
      ...sections,
      sourceSessionIds: rows.map((row) => row.id),
      generatedByAgent: "fixture",
      promptVersion: "fixture-v1",
    });
    return saved.outcome === "report_summary_saved" && this.#keep(`report:${name}`, saved.summary.id);
  }

  _deleteReport({ report }) {
    const row = this.#row("report", report);
    return Boolean(row) && this.store.deleteReportSummary(row.id).outcome === "report_summary_deleted";
  }

  _candidate({ name, session }) {
    const from = this.#row("session", session);
    if (!from || this.#row("candidate", name)) return false;
    const asked = this.store.requestKnowledgeCandidates(this.#root(from.project_id));
    if (asked.outcome !== "knowledge_candidate_request") return false;
    const { id: requestId, sourceSessionIds } = asked.request;
    this.store.getKnowledgeCandidateContext({ requestId });
    const text = { title: `Candidate ${name}`, body: "Synthetic.", rationale: "Synthetic." };
    const candidate = { sourceSessionId: from.id, kind: "gotcha", tags: [], references: [], appliesTo: [], ...text };
    const candidates = sourceSessionIds.includes(from.id) ? [candidate] : [];
    const sent = this.store.submitKnowledgeCandidates({ requestId, candidates });
    return candidates.length > 0 && this.#keep(`candidate:${name}`, sent.candidates[0].id);
  }

  _decide({ candidate, decision }) {
    const row = this.#row("candidate", candidate);
    if (!row) return false;
    const result = this.store.decideKnowledgeCandidate({ candidateId: row.id, decision });
    if (result.knowledge) this.#keep(`knowledge:${candidate}-accepted`, result.knowledge.id);
    return result.outcome === "knowledge_candidate_decided";
  }

  /** The project's export file as it is now, kept under a name. */
  _export({ project, file }) {
    const bundle = this.store.exportProjectData({ type: "project", projectId: this.#project(project).id });
    this.#shared.files.set(file, JSON.stringify(bundle));
  }

  _import({ file }) {
    this.store.importProjectData({ bundle: JSON.parse(this.#shared.files.get(file)), remap: [] });
  }

  /** SQL: sets columns of a named row. `{session:a}` in a value becomes that id. */
  _raw({ name, set }) {
    const [type, bare] = name.split(":");
    const row = this.#row(type, bare);
    if (!row) return false;
    for (const [column, value] of Object.entries(set))
      this.db
        .prepare(`UPDATE ${TABLE_OF[type]} SET ${column} = ? WHERE id = ?`)
        .run(value?.replace(/\{(\w+:[\w-]+)\}/g, (_, other) => this.idOf(other)) ?? null, row.id);
    if (set.id) this.#keep(name, this.idOf(set.id.slice(1, -1)));
  }

  /**
   * SQL: no product write moves a stored Session to another project (an import maps the project as it inserts).
   * A Session stays when the schema ties its project to another row: knowledge that cites it, cleanup evidence or a cleanup request's copy of its item.
   */
  _moveSession({ session, project }) {
    const [row, target] = [this.#row("session", session), this.#project(project)];
    const cites = `SELECT 1 FROM knowledge WHERE session_id = ?1 OR last_confirmed_session_id = ?1
      UNION ALL SELECT 1 FROM outstanding_cleanup_proposal_evidence WHERE session_id = ?1
      UNION ALL SELECT 1 FROM outstanding_cleanup_request_items WHERE source_session_id = ?1`;
    if (!row || !target || this.db.prepare(cites).get(row.id)) return false;
    this.db.prepare("UPDATE sessions SET project_id = ? WHERE id = ?").run(target.id, row.id);
  }

  #bare(id) {
    for (const [name, known] of this.#shared.ids) if (known === id) return name.slice(name.indexOf(":") + 1);
    return id;
  }

  /** The name of one end of the `nth` stored link, counted around: a random sequence has no names to give. */
  #endOfLink(nth, column) {
    const rows = this.db.prepare(`SELECT ${column} AS id FROM session_links ORDER BY rowid`).all();
    return rows.length > 0 ? this.#bare(rows[nth % rows.length].id) : undefined;
  }

  /** The pending items with these texts, one per text. */
  #pendingItems(texts, projectId) {
    const sql = `SELECT id FROM outstanding_items WHERE text = ?1 AND status = 'pending'
      AND (?2 IS NULL OR project_id = ?2) ORDER BY created_at DESC, id LIMIT 1`;
    return texts.flatMap((text) => this.db.prepare(sql).get(text, projectId ?? null)?.id ?? []);
  }

  #keep(name, id) {
    this.#shared.ids.set(name, id);
  }

  #project(name) {
    return this.db.prepare("SELECT * FROM projects WHERE name = ?").get(name);
  }

  #root(projectId) {
    return this.db.prepare("SELECT root_path FROM projects WHERE id = ?").get(projectId).root_path;
  }

  #row(type, name) {
    const id = this.idOf(`${type}:${name}`);
    return id && this.db.prepare(`SELECT * FROM ${TABLE_OF[type]} WHERE id = ?`).get(id);
  }
}
