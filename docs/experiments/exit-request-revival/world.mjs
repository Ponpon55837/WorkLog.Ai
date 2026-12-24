// The product behind the interface the cases and the sequences run: two real stores of ../exit-open-requests/world.mjs
// (which also sets the clock and the ids) and, per table, the calls of its service. Every read names its columns.
import { seedIds, setClock, twoMachines } from "../exit-open-requests/world.mjs";
import { holdsPlace, scopeOf } from "./truth.mjs";

export { seedIds, setClock };

const rowsSql = (table, { key = "idempotency_key", started = "started_at", reason = "failure_reason", content }) =>
  `SELECT id, ${key} AS key, project_id AS projectId, status, requested_at AS requestedAt, ${started} AS startedAt,
     completed_at AS completedAt, ${reason} AS reason, ${content} AS content FROM ${table} ORDER BY id`;

const FICTIONAL = "Fictional.";
const DAY = { period: "day", date: "2030-01-01", timeZone: "UTC" };

/** Per table: how its rows and results read, and its calls. A call that a table does not have is absent. */
const SERVICES = {
  agent_review: {
    rows: rowsSql("agent_review_requests", { content: "completion_pages_json" }),
    results: "SELECT id, request_id AS requestId FROM agent_review_request_items WHERE outcome IS NOT NULL ORDER BY id",
    children: ["agent_review_request_items", "agent_review_submissions"],
    create: (m, project, key) => m.store.createAgentReviewRequest({ projectId: project.id, idempotencyKey: key }),
    read: (m, requestId) => m.store.getAgentReviewContext({ requestId }),
    submit(m, requestId, key) {
      // A closed request answers without items; the submission is then empty and must be refused.
      const { items = [] } = m.store.getAgentReviewContext({ requestId });
      const verdicts = items
        .filter((item) => item.state === "open")
        .map((item) => ({ itemKind: item.itemKind, itemId: item.id, verdict: "confirm", reason: FICTIONAL }));
      return m.store.submitAgentReviewVerdicts({ requestId, idempotencyKey: key, complete: true, verdicts });
    },
    cancel: (m, requestId) => m.store.cancelAgentReviewRequest(requestId),
    timeOut: (m) => m.store.listAgentReviewRequests({}),
  },
  outstanding_cleanup: {
    rows: rowsSql("outstanding_cleanup_requests", { started: "NULL", reason: "NULL", content: "NULL" }),
    results: `SELECT id, request_id AS requestId FROM outstanding_cleanup_request_items
              WHERE examined_submission_id IS NOT NULL ORDER BY id`,
    children: ["outstanding_cleanup_request_items", "outstanding_cleanup_submissions", "outstanding_cleanup_proposals"],
    create: (m, project, key) => m.store.createOutstandingCleanupRequest({ projectId: project.id, idempotencyKey: key }),
    read: (m, requestId) => m.store.getOutstandingCleanupContext({ requestId }),
    submit(m, requestId, key) {
      const ids = m.db
        .prepare(
          `SELECT item_id AS id FROM outstanding_cleanup_request_items
           WHERE request_id = ? AND examined_submission_id IS NULL ORDER BY position`,
        )
        .all(requestId)
        .map(({ id }) => id);
      let answer;
      // The product takes at most 20 items in one submission.
      for (let from = 0; from < Math.max(ids.length, 1); from += 20) {
        const examinedItemIds = ids.slice(from, from + 20);
        const input = { requestId, idempotencyKey: `${key}-${from}`, examinedItemIds, proposals: [] };
        answer = m.store.submitOutstandingCleanupProposals(input);
      }
      return answer;
    },
    cancel: (m, requestId) => m.store.cancelOutstandingCleanupRequest(requestId),
  },
  knowledge_candidate: {
    rows: rowsSql("knowledge_candidate_requests", { key: "NULL", content: "candidate_count" }),
    results: "SELECT id, request_id AS requestId FROM knowledge_candidates ORDER BY id",
    children: ["knowledge_candidates"],
    create: (m, project) => m.store.requestKnowledgeCandidates(project.root),
    read: (m, requestId) => m.store.getKnowledgeCandidateContext({ requestId }),
    submit(m, requestId) {
      m.store.getKnowledgeCandidateContext({ requestId });
      // A closed request answers without its sources, so they come from the row.
      const { ids } = m.db
        .prepare("SELECT source_session_ids_json AS ids FROM knowledge_candidate_requests WHERE id = ?")
        .get(requestId);
      const [sourceSessionId] = JSON.parse(ids);
      const text = { title: FICTIONAL, body: FICTIONAL, rationale: FICTIONAL };
      const candidate = { sourceSessionId, kind: "gotcha", ...text, tags: [], references: [], appliesTo: [] };
      return m.store.submitKnowledgeCandidates({ requestId, candidates: [candidate] });
    },
    cancel: (m, requestId) => m.store.cancelKnowledgeCandidateRequest(requestId),
    timeOut: (m) => m.store.listKnowledgeCandidates({}),
  },
  report_synthesis: {
    rows: rowsSql("report_synthesis_requests", { content: "NULL" }),
    results: "SELECT id, request_id AS requestId FROM report_summaries ORDER BY id",
    children: ["report_summaries"],
    create: (m, project, key) =>
      m.store.createReportSynthesisRequest({ ...(project && { projectId: project.id }), ...DAY, idempotencyKey: key }),
    read: (m, requestId) => m.store.getReportSynthesisContext({ requestId }),
    submit(m, requestId) {
      m.store.getReportSynthesisContext({ requestId });
      const lists = { highlights: [], risks: [], decisions: [], nextSteps: [], sourceSessionIds: [] };
      const by = { generatedByAgent: "fictional", promptVersion: "v1" };
      return m.store.saveReportSummary({ requestId, title: FICTIONAL, executiveSummary: FICTIONAL, ...lists, ...by });
    },
    cancel: (m, requestId) => m.store.cancelReportSynthesisRequest(requestId),
    timeOut: (m) => m.store.listReportSynthesisRequests({}),
    retry: (m, requestId) => m.store.retryReportSynthesisRequest(requestId),
  },
};

/** One machine seen through one table. */
export class Side {
  #sessions = 0;
  #submissions = 0;
  #table;
  #service;

  constructor(name, table, machine) {
    this.name = name;
    this.#table = table;
    this.#service = SERVICES[Object.keys(SERVICES).find((key) => table.table === `${key}_requests`)];
    this.machine = machine;
  }

  has(call) {
    return this.#service[call] !== undefined;
  }

  #read(sql) {
    return this.machine.db
      .prepare(sql)
      .all()
      .map((row) => ({ ...row }));
  }

  rows() {
    return this.#read(this.#service.rows);
  }

  row(id) {
    return this.rows().find((row) => row.id === id);
  }

  results() {
    return this.#read(this.#service.results);
  }

  /** A Session that leaves a decision to review, an item to clean up and a Session to take Knowledge from. */
  session(name) {
    const text = `${this.name} ${(this.#sessions += 1)}`;
    const result = this.machine.store.finalizeSession({
      projectRoot: this.machine.projects[name].root,
      idempotencyKey: `session ${text}`,
      title: `Fictional Session ${text}`,
      summary: `Fictional summary ${text}.`,
      workSummary: {
        outcomes: [`Fictional outcome ${text}`],
        scope: [],
        decisions: [{ text: `Fictional choice ${text}`, origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [`Fictional step ${text}`],
      },
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error(`finalize answered ${result.outcome}`);
  }

  /** The id of the request the caller now holds: a new one, or the open one of the project. */
  create(scope, key) {
    this.session(scope ?? "p1");
    const answer = this.#service.create(this.machine, scope === null ? undefined : this.machine.projects[scope], key);
    const id = answer.request?.id ?? answer.requestId;
    if (id === undefined) throw new Error(`create answered ${JSON.stringify(answer)}`);
    return id;
  }

  read(id) {
    return this.#service.read(this.machine, id);
  }

  complete(id) {
    if (!holdsPlace(this.#table, this.row(id))) return undefined;
    return this.submit(id);
  }

  /** The submission of an Agent that still holds the id, whatever the state of the request; a new one each time. */
  submit(id) {
    return this.#service.submit(this.machine, id, `submit-${this.name}-${(this.#submissions += 1)}`);
  }

  cancel(id) {
    return this.#service.cancel(this.machine, id);
  }

  /** What the next call after a silent half hour does first. */
  timeOut() {
    this.#service.timeOut?.(this.machine);
  }

  retry(id) {
    return this.#service.retry?.(this.machine, id);
  }

  file() {
    return this.machine.file();
  }

  preview(file, how) {
    return this.machine.preview(file, how);
  }

  import(file, how) {
    return this.machine.import(file, how);
  }

  /** The requests of a file as the rows here read. */
  rowsOf(file) {
    return file.tables[this.#table.table].map((row) => ({
      id: row.id,
      key: row.idempotency_key ?? null,
      projectId: row.project_id ?? null,
      status: row.status,
      requestedAt: row.requested_at,
      startedAt: row.started_at ?? null,
      completedAt: row.completed_at ?? null,
      reason: row.failure_reason ?? null,
      content: row.completion_pages_json ?? row.candidate_count ?? null,
    }));
  }

  /**
   * Brings the open request `id` of `other` here with the Sessions it is about. The request itself is written to the
   * table, so this works for a product whose import carries no open request too.
   */
  share(other, id) {
    const file = other.file();
    const shared = file.tables[this.#table.table].find((row) => row.id === id);
    const children = this.#service.children.map((name) => [
      name,
      file.tables[name].filter((row) => row.request_id === id),
    ]);
    file.tables[this.#table.table] = file.tables[this.#table.table].filter((row) => !holdsPlace(this.#table, row));
    const left = new Set(file.tables[this.#table.table].map((row) => row.id));
    for (const [name] of children) file.tables[name] = file.tables[name].filter((row) => left.has(row.request_id));
    this.import(file, { strategy: "merge", entry: "bundle" });
    for (const [name, rows] of [[this.#table.table, [shared]], ...children]) {
      for (const row of rows) insert(this.machine.db, name, row);
    }
  }
}

function insert(db, table, row) {
  const columns = Object.keys(row);
  const values = columns.map((column) => row[column]);
  db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...values);
}

export function twoSides(table) {
  const { a, b } = twoMachines();
  return { a: new Side("a", table, a), b: new Side("b", table, b), close: () => [a, b].forEach((m) => m.close()) };
}

/** The product behind the interface `breachesOf` runs. */
export class ProductWorld {
  #sides;
  #table;
  #ids = new Map();

  constructor(table, seed) {
    seedIds(seed);
    setClock(Date.UTC(2030, 0, 1, 8));
    this.#table = table;
    this.#sides = twoSides(table);
  }

  rows(machine) {
    return this.#sides[machine].rows();
  }

  results(machine) {
    return this.#sides[machine].results();
  }

  step(step, now) {
    setClock(now);
    const side = this.#sides[step.on ?? step.to];
    const id = this.#ids.get(step.label);
    if (step.op === "create") this.#ids.set(step.label, side.create(step.scope, `key-${step.label}`));
    else if (step.op === "timeout") side.timeOut();
    else if (step.op === "share") this.#share(side, this.#sides[step.from], id);
    else if (side.row(id)) side[step.op](id);
  }

  #share(side, other, id) {
    const row = other.row(id);
    if (!row || !holdsPlace(this.#table, row) || side.row(id)) return;
    const held = side.rows().filter((entry) => holdsPlace(this.#table, entry) && scopeOf(entry) === scopeOf(row));
    if (this.#table.oneOpen && held.length > 0) return;
    side.share(other, id);
  }

  import({ from, to, strategy, entry }, now) {
    setClock(now);
    const side = this.#sides[to];
    const file = this.#sides[from].file();
    const results = this.#sides[from].results();
    const how = { strategy, entry };
    const preview = side.preview(file, how);
    const result = side.import(file, { ...how, expectedPlanDigest: preview.planDigest });
    const planned = { added: preview.additions[this.#table.table] ?? 0, updated: preview.updates[this.#table.table] ?? 0 };
    return {
      file: side.rowsOf(file),
      results,
      planned,
      sameDigest: preview.planDigest === result.planDigest,
      again: () => side.import(file, how),
    };
  }

  close() {
    this.#sides.close();
  }
}
