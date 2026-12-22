// The driver of the product as it is: real writes, real reads, a database file in a temporary directory. Build first
// (`pnpm build`). Imported from dist sub-files, because the package does not export them: `graph-path-search.js`.
// Two reads have no public entry that returns a whole neighbourhood, so the private production method is called as is:
// `ContextRecallService.readSupplementSources` and `GraphPathSearch.candidates`. Neither has pages; the driver cuts
// their complete list, so page checks of those two readers say nothing about the product.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { GraphPathSearch } from "../../../packages/storage/dist/graph-path-search.js";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";

const CREATED_AT = "2026-01-01T00:00:00.000Z";
const TEXT = { outcomes: ["Synthetic"], scope: [], decisions: [], verification: [], nextSteps: [] };
/** The fewest nodes a graph page takes; its link meter is the same number. */
const GRAPH_MIN_PAGE = 3;

const nextOf = (completeness) => (completeness.state === "partial" ? completeness.nextCursor : undefined);

export class ProductDriver {
  constructor(directory) {
    this.name = "product";
    this.store = new WorkIntelligenceStore(join(directory, "adjacency.sqlite"), {
      backup: { directory: join(directory, "backups"), keep: 1 },
    });
    this.db = this.store.databaseHandle;
    this.directory = directory;
    this.projects = new Map();
    this.lastImport = undefined;
    this.template = undefined;
    this.imports = 0;
  }

  apply(steps) {
    return steps.map((step) => this.knowsProjects(step) && this[step.type](step) !== false);
  }

  /** A shortened sequence can name a project it no longer adds: such a step is refused. */
  knowsProjects({ type, id, projectId, sessions = [] }) {
    const named = [projectId, type === "project" ? id : undefined, ...sessions.map((session) => session.projectId)];
    return named.every((name) => name === undefined || this.projects.has(name));
  }

  /** The three tables as they are, in one read transaction. */
  facts() {
    this.db.exec("BEGIN");
    try {
      return {
        projects: this.db
          .prepare("SELECT id, status, name FROM projects")
          .all()
          .map((row) => ({ ...row })),
        sessions: this.db
          .prepare(
            `SELECT id, project_id AS projectId, walk_seq AS walkSeq, started_at AS startedAt,
               completed_at AS completedAt, voided_at AS voidedAt, title FROM sessions`,
          )
          .all()
          .map((row) => ({ ...row })),
        links: this.db
          .prepare(
            `SELECT id, session_id AS sessionId, related_session_id AS relatedId, relation, removed_at AS removedAt,
               walk_seq AS walkSeq FROM session_links`,
          )
          .all()
          .map((row) => ({ ...row })),
      };
    } finally {
      this.db.exec("COMMIT");
    }
  }

  close() {
    this.store.close();
  }

  // Steps. The project ids of a sequence are names; the product gives its own ids (`projectId` maps them).

  projectId(name) {
    return this.projects.get(name);
  }

  addProject({ id }) {
    const root = join(this.directory, `project-${id}`);
    mkdirSync(root, { recursive: true });
    const project = this.store.addProject(id, root);
    this.store.updateProject(project.id, { status: "tracked" });
    this.projects.set(id, project.id);
    if (this.template !== undefined) return;
    // One real write gives the row every other Session copies; it is removed again.
    const result = this.store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "template",
      title: "Synthetic template",
      summary: "Synthetic.",
      completedAt: CREATED_AT,
      workSummary: TEXT,
      changedFiles: [],
      verification: { status: "passed" },
    });
    this.template = { ...this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(result.session.id) };
    delete this.template.walk_seq;
    delete this.template.change_seq;
    this.db.prepare("DELETE FROM sessions WHERE id = ?").run(result.session.id);
  }

  /** A raw insert, so a sequence can choose the id; the database gives the stamps. */
  addSession({ id, projectId, completedAt, startedAt = null }) {
    const row = {
      ...this.template,
      id,
      idempotency_key: id,
      title: id,
      project_id: this.projectId(projectId),
      completed_at: completedAt,
      started_at: startedAt,
    };
    const columns = Object.keys(row);
    this.db
      .prepare(`INSERT INTO sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
      .run(...Object.values(row));
  }

  link({ from, to, relation }) {
    const input = { sessionId: from, relatedSessionId: to, relation, linked: true };
    return this.store.linkSessions(input).outcome === "session_link_updated";
  }

  unlink({ from, to }) {
    const input = { sessionId: from, relatedSessionId: to, relation: "related", linked: false };
    return this.store.linkSessions(input).outcome === "session_link_updated";
  }

  void({ id, voided }) {
    const input = { sessionId: id, voided, ...(voided ? { reason: "Synthetic reason." } : {}) };
    return this.store.setSessionVoid(input).outcome === "session_void_updated";
  }

  complete({ id, completedAt }) {
    this.store.updateSessionMetadata({ sessionId: id, completedAt });
    return this.store.getSessionById(id)?.completedAt === completedAt;
  }

  start({ id, startedAt }) {
    this.store.updateSessionMetadata({ sessionId: id, startedAt });
    return this.store.getSessionById(id)?.startedAt === startedAt;
  }

  /** No product write moves a Session to another project; the readers are asked about the state a raw write makes. */
  move({ id, projectId }) {
    const sql = "UPDATE sessions SET project_id = ? WHERE id = ?";
    return this.db.prepare(sql).run(this.projectId(projectId), id).changes > 0;
  }

  project({ id, status }) {
    return this.store.updateProject(this.projectId(id), { status }) !== undefined;
  }

  retitle({ id, projectId, title }) {
    this.store.updateProject(this.projectId(projectId), { name: title });
    return this.store.updateSessionTitle({ sessionId: id, title }).outcome === "title_updated";
  }

  /** The step's rows as a file of another computer: this database's own export, cut to them and changed. */
  import({ sessions, links }) {
    const bundle = this.store.exportProjectData({ type: "all" });
    const known = new Map(bundle.tables.sessions.map((row) => [row.id, row]));
    const knownLinks = new Map(
      bundle.tables.session_links.map((row) => [`${row.session_id}>${row.related_session_id}`, row]),
    );
    const now = new Date().toISOString();
    this.imports += 1;
    const rows = new Map();
    const deleted = (id) =>
      this.db.prepare("SELECT 1 AS found FROM session_deletion_audit WHERE session_id = ?").get(id) !== undefined;
    for (const row of sessions) {
      const local = known.get(row.id);
      if (local && !row.update) rows.set(row.id, local);
      else if (local)
        rows.set(row.id, {
          ...local,
          completed_at: row.completedAt,
          voided_at: row.voided ? now : null,
          updated_at: now,
        });
      else
        rows.set(row.id, {
          ...this.exportedTemplate(bundle),
          id: row.id,
          idempotency_key: row.id,
          title: row.id,
          project_id: this.projectId(row.projectId),
          completed_at: row.completedAt,
          started_at: row.startedAt ?? null,
          updated_at: deleted(row.id) ? now : null,
        });
    }
    const linkRows = [];
    for (const [index, { from, to, relation, removed = false, update = false }] of links.entries()) {
      // A link's two Sessions must be in the file.
      for (const id of [from, to]) if (!rows.has(id) && known.has(id)) rows.set(id, known.get(id));
      const local = knownLinks.get(`${from}>${to}`);
      if (local && !update) linkRows.push(local);
      else
        linkRows.push({
          id: local?.id ?? `link-import-${this.imports}-${index}`,
          session_id: from,
          related_session_id: to,
          relation,
          source: "web",
          created_at: local?.created_at ?? CREATED_AT,
          removed_at: local && removed ? now : null,
          changed_at: local ? now : null,
        });
    }
    const empty = Object.fromEntries(Object.keys(bundle.tables).map((table) => [table, []]));
    const tables = {
      ...empty,
      projects: bundle.tables.projects,
      sessions: [...rows.values()],
      session_links: linkRows,
    };
    this.lastImport = { ...bundle, tables };
    return this.store.importProjectData({ bundle: this.lastImport, strategy: "newer-wins" }).changed;
  }

  exportedTemplate(bundle) {
    const sample = bundle.tables.sessions[0];
    return Object.fromEntries(Object.keys(sample).map((column) => [column, this.template[column] ?? null]));
  }

  reimport() {
    if (this.lastImport === undefined) return false;
    this.store.importProjectData({ bundle: this.lastImport, strategy: "newer-wins" });
  }

  deleteSession({ id }) {
    if (!this.store.getSessionById(id)?.voided) return false;
    this.store.deleteSession(id);
  }

  // Reads.

  supports() {
    return true;
  }

  /** A page of the reader's own size, except that graph takes at least `GRAPH_MIN_PAGE`. */
  page(query, cursor, size) {
    const asked = { ...query, projectId: query.projectId && this.projectId(query.projectId) };
    if (query.reader === "links") return this.linksPage(asked, cursor, size);
    if (query.reader === "graph" || query.reader === "timeline") {
      if (query.node !== null) return cut(this.ofNode(asked), cursor, size);
      return query.reader === "graph" ? this.graphPage(asked, cursor, size) : this.timelinePage(asked, cursor, size);
    }
    const readers = { supplement: this.supplement, path: this.path, table: this.table };
    return cut(readers[query.reader].call(this, asked), cursor, size);
  }

  linksPage({ node }, cursor, limit) {
    const page = this.store.listSessionLinks({ sessionId: node, cursor, limit });
    if (page.outcome === "not_found") return { items: [], next: undefined };
    if (page.outcome !== "session_links_page") throw new Error(`Links page: ${page.outcome}`);
    const text = (link) => `${link.relation} ${link.sessionId}${link.voided ? " voided" : ""}`;
    return { items: page.items.map(text), next: nextOf(page.completeness) };
  }

  /** One Session per page, so the Session a page lists is the one its link edges belong to. */
  graphPage({ projectId }, cursor, size) {
    const page = this.store.getGraph({ projectId, limit: 1, pageSize: Math.max(size, GRAPH_MIN_PAGE), cursor });
    if (page.outcome === "skipped") return { items: [], next: undefined };
    if (page.outcome !== "graph") throw new Error(`Graph page: ${page.outcome}`);
    const links = page.edges.filter((edge) => edge.kind === "session_link");
    return { items: links.map(madeTo), next: nextOf(page.completeness), anchor: page.sourceSessionIds[0] };
  }

  /** `size` counts Sessions and links together, so a page can hold no link and still have a next one. */
  timelinePage({ projectId, range }, cursor, limit) {
    const page = this.store.getTimeline({ projectId, ...range, timeZone: "UTC", limit, cursor });
    if (page.outcome === "skipped") return { items: [], next: undefined };
    if (page.outcome !== "timeline") throw new Error(`Timeline page: ${page.outcome}`);
    const text = (link) => `${link.sessionId}>${link.relatedSessionId} ${link.relation}`;
    return { items: page.links.map(text), next: nextOf(page.completeness), anchor: page.sessions.at(-1)?.id };
  }

  /** The links the graph or timeline lists under one Session: the stream one row at a time, by the last Session seen. */
  ofNode(query) {
    const items = [];
    let cursor;
    let anchor;
    do {
      const page = this.page({ ...query, projectId: this.nameOf(query.projectId), node: null }, cursor, 1);
      anchor = page.anchor ?? anchor;
      if (anchor === query.node) items.push(...page.items);
      cursor = page.next;
    } while (cursor !== undefined);
    return items;
  }

  nameOf(projectId) {
    return [...this.projects].find(([, id]) => id === projectId)?.[0];
  }

  /**
   * The links the context's supplement read accepts for one source Session. With every Session already shown, no
   * item fills a slot and the meter covers every link, so the read runs to the end. Its callers only pass live
   * Sessions of tracked projects; the project half of that is checked here.
   */
  supplement({ node }) {
    const session = this.store.getSessionById(node);
    if (!session || this.store.getProjectById(session.projectId).status !== "tracked") return [];
    const everySession = this.db.prepare("SELECT id FROM sessions").all();
    const read = this.supplementRead(node, everySession);
    if (read.some((links) => links.cut)) throw new Error("The supplement read was cut.");
    return read.flatMap((links) => links.items.map((item) => `${item.includedBecause.relation} ${item.id}`));
  }

  supplementRead(node, shown) {
    const context = {
      relevant: { sessions: [{ id: node }], knowledge: [] },
      recentSessions: shown,
      recentDecisions: [],
      completeness: { state: "complete" },
    };
    const { reads } = this.store.contextRecallService.readSupplementSources(context);
    return reads.flatMap(({ parents, related }) => [parents, related]);
  }

  /** The link relations the path search reads when it expands one Session. */
  path({ node, projectId }) {
    const search = new GraphPathSearch(this.db, this.store);
    search.scopeProjectId = projectId;
    const links = [...search.candidates(`session:${node}`)].filter((found) => found?.edge.kind === "session_link");
    return links.map(({ edge }) => madeTo(edge));
  }

  /** Not a product read: SQLite's own order of the key, to hold the oracle's text order against. */
  table() {
    return this.db
      .prepare(
        `WITH ends AS (
           SELECT session_id AS node, related_session_id AS other, walk_seq,
             CASE relation WHEN 'related' THEN 'related' ELSE 'continues' END AS relation
             FROM session_links WHERE removed_at IS NULL
           UNION ALL
           SELECT related_session_id, session_id, walk_seq,
             CASE relation WHEN 'related' THEN 'related' ELSE 'continued_by' END
             FROM session_links WHERE removed_at IS NULL)
         SELECT e.node || '|' || e.relation || '|' || e.walk_seq || '|' || e.other || '|' || (s.voided_at IS NOT NULL)
             AS text
           FROM ends e JOIN sessions s ON s.id = e.other JOIN projects p ON p.id = s.project_id
          WHERE p.status = 'tracked' ORDER BY e.node, e.relation, e.walk_seq`,
      )
      .all()
      .map(({ text }) => text);
  }
}

/** A graph link edge goes from the linked Session to the one that made the link. */
function madeTo(edge) {
  return `${edge.to.slice("session:".length)}>${edge.from.slice("session:".length)}`;
}

function cut(items, cursor, size) {
  const from = cursor ?? 0;
  const end = from + size;
  return { items: items.slice(from, end), next: end < items.length ? end : undefined };
}
