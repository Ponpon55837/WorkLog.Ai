// The finalize the scale bench writes and how it splits that whole call by statement (docs/testing.md, "寫入成本").
import { backdateKnowledgeCreation } from "./synthetic-scale.mjs";

/** @typedef {import("@work-intelligence/schema").FinalizeSessionInput} FinalizeSessionInput */
/**
 * The ids prepareFinalizeReferences wrote for one finalize.
 * @typedef {object} FinalizeReferences
 * @property {string} parentSessionId
 * @property {string} relatedSessionId
 * @property {string} resolvedItemId
 * @property {string} supersededItemId
 * @property {string} appliedKnowledgeId
 * @property {string} contradictedKnowledgeId
 * @property {string} reviewPath
 * @property {string} reviewKnowledgeId
 */
/**
 * What the read probe adds up per statement.
 * @typedef {object} StatementTotals
 * @property {number} executions
 * @property {number} [vmSteps]
 * @property {number} rows
 * @property {number} aggregatedRows
 * @property {number} bytes
 * @property {number} ms
 */
/**
 * @typedef {object} CallCase
 * @property {string} name
 * @property {number} statements
 * @property {number | undefined} vmSteps
 * @property {number} rows
 * @property {number} aggregatedRows
 * @property {number} bytes
 * @property {number} ms
 */
/**
 * The part of a store prepareFinalizeReferences uses.
 * @typedef {Pick<import("../../src/index.js").WorkIntelligenceStore, "finalizeSession" | "recordKnowledge" | "pendingOutstandingItemsForSessions" | "databaseHandle">} FinalizeStore
 */

/**
 * The measured sample (after the warm-up, 0-based) the whole call is taken from. The work after the commit grows by
 * one Session per finalize (each one is a Session after every page's position), so the samples differ; the call is
 * one fixed sample, the same at every tier and whatever `--runs` is. The transaction is checked on every sample.
 */
export const CALL_SAMPLE = 0;

/** The measured sample the whole call is taken from, out of the samples after the warm-up. */
/**
 * @template Sample
 * @param {readonly Sample[]} measured
 * @returns {Sample}
 */
export function callSample(measured) {
  if (measured.length <= CALL_SAMPLE) throw new Error(`The whole call needs at least ${CALL_SAMPLE + 1} sample(s).`);
  return measured[CALL_SAMPLE];
}

/**
 * Writes, before the measured calls, the rows finalize `index` refers to, each made the same way for every finalize
 * and at every tier, so every sample's transaction does the same work: a linked parent Session whose three next steps
 * become the items this finalize resolves, supersedes and continues, a related Session with one more, Knowledge it
 * applies and contradicts, and Knowledge on a file no Session touched that its changed files put in doubt, created
 * before the project's oldest Session (KNOWLEDGE_IN_DOUBT_CREATED_AT) as in a real file, so the walk back to it reads
 * every Session of the project (reviewDataState checks it). Returns their ids.
 * @param {FinalizeStore} store
 * @param {string} root
 * @param {number} index
 * @returns {FinalizeReferences}
 */
export function prepareFinalizeReferences(store, root, index) {
  const reviewPath = `src/bench/review-${index}.ts`;
  /**
   * @param {string} role
   * @param {string[]} nextSteps
   */
  const linked = (role, nextSteps) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `scale-finalize-${role}-${index}`,
      title: `Scale ${role} ${index}`,
      summary: `Synthetic ${role} Session.`,
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
      changedFiles: [`src/bench/${role}-${index}.ts`],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error(`Could not write the ${role} Session of finalize ${index}.`);
    return result.session;
  };
  /**
   * @param {string} role
   * @param {string} appliesTo
   */
  const knowledge = (role, appliesTo) => {
    const result = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: `scale-finalize-${role}-${index}`,
      kind: "gotcha",
      title: `Synthetic ${role} rule ${index}`,
      body: `Synthetic Knowledge the write benchmark marks ${role}.`,
      appliesTo: [appliesTo],
    });
    if (result.outcome !== "knowledge_recorded") throw new Error(`Could not record the ${role} Knowledge.`);
    return result.knowledge.id;
  };
  const parent = linked("parent", ["Resolve the parent step", "Replace the parent step", "Continue the parent step"]);
  const related = linked("related", ["Continue the related step"]);
  const items = store.pendingOutstandingItemsForSessions([parent.id]);
  /** @param {string} text */
  const item = (text) => {
    const found = items.find((candidate) => candidate.text === text);
    if (!found) throw new Error(`The parent Session has no pending step "${text}".`);
    return found.id;
  };
  const reviewKnowledgeId = knowledge("review", reviewPath);
  backdateKnowledgeCreation(store.databaseHandle, reviewKnowledgeId);
  return {
    parentSessionId: parent.id,
    relatedSessionId: related.id,
    resolvedItemId: item("Resolve the parent step"),
    supersededItemId: item("Replace the parent step"),
    appliedKnowledgeId: knowledge("applied", `src/bench/applied-${index}.ts`),
    contradictedKnowledgeId: knowledge("contradicted", `src/bench/contradicted-${index}.ts`),
    reviewPath,
    reviewKnowledgeId,
  };
}

/**
 * The data state the review's walk back is measured in, as problems (none when it holds): the Knowledge in doubt was
 * created before the oldest Session of the project, so the walk (selectNewlyInDoubt, from max(created_at, last
 * confirmation)) reads all of the project's Sessions, and the call listed it, so the review found it by its path key
 * (findKnowledgeToReview) and the walk ran for it.
 * @param {import("node:sqlite").DatabaseSync} database
 * @param {FinalizeReferences} references
 * @param {{ knowledgeToReview?: ReadonlyArray<{ id: string }> }} result
 * @returns {string[]}
 */
export function reviewDataState(database, references, result) {
  const row = database
    .prepare(
      `SELECT k.created_at,
              (SELECT MIN(s.completed_at) FROM sessions s WHERE s.project_id = k.project_id AND s.voided_at IS NULL) AS oldest
       FROM knowledge k WHERE k.id = ?`,
    )
    .get(references.reviewKnowledgeId);
  if (!row) throw new Error("The Knowledge in doubt is not in the database.");
  const { created_at: createdAt, oldest } = row;
  const problems = [];
  // Both are ISO-8601 text; a Session-less project has no oldest, and nothing then is before it.
  if (typeof createdAt !== "string" || typeof oldest !== "string" || !(createdAt < oldest))
    problems.push(
      `The Knowledge in doubt was created at ${createdAt}, not before the project's oldest Session (${oldest}).`,
    );
  if (!result.knowledgeToReview?.some((hint) => hint.id === references.reviewKnowledgeId))
    problems.push("The call did not list the Knowledge in doubt, so its walk back was not measured.");
  return problems;
}

/**
 * Finalize `index` of the write benchmark, every optional field of finalizeSessionInputSchema filled (inner ones too),
 * so the transaction and the reminders after it run every branch an input can reach. finalize-call.test.ts checks the
 * coverage against the schema, so a field added there needs a value here.
 * @param {string} root
 * @param {number} index
 * @param {FinalizeReferences} refs
 * @param {number} [now]
 * @returns {FinalizeSessionInput & { workSummary: NonNullable<FinalizeSessionInput["workSummary"]> }}
 */
export function finalizeInput(root, index, refs, now = Date.now()) {
  const files = [
    ...Array.from({ length: 19 }, (_, file) => `src/area-${file % 20}/mod-${index % 20}/file-${file}.ts`),
    refs.reviewPath,
  ];
  const at = (secondsBefore) => new Date(now - secondsBefore * 1000).toISOString();
  return /** @satisfies {FinalizeSessionInput} */ ({
    projectRoot: root,
    idempotencyKey: `scale-finalize-${index}`,
    title: `Scale finalize ${index}`,
    summary: "Synthetic write benchmark.",
    workSummary: {
      outcomes: [`Finished synthetic task ${index}`],
      scope: ["src/area-0"],
      decisions: ["Synthetic user decision", { text: "Synthetic Agent decision", origin: "agent_autonomous" }],
      verification: ["pnpm test passed"],
      nextSteps: [`Synthetic follow-up ${index}`],
    },
    externalSessionId: `scale-external-${index}`,
    agentModel: "synthetic-model",
    handoffPath: "HANDOFF.md",
    handoffContent: `Synthetic handoff ${index}.`,
    events: Array.from({ length: 10 }, (_, event) => ({
      type: "execution",
      summary: `Step ${event}`,
      details: { step: event },
      occurredAt: at(11 - event),
    })),
    changedFiles: files,
    baselineChangedFiles: ["src/baseline/kept.ts", files[0]],
    baselineReEditedFiles: [files[0]],
    changedFilesProvenance: [{ path: files[1], sources: ["agent"], references: ["synthetic transcript"] }],
    changedFileChanges: [
      { path: files[1], status: "modified" },
      { path: files[2], status: "renamed", previousPath: `src/old/file-${index}.ts` },
    ],
    verification: { status: "passed", summary: "synthetic", gaps: ["No browser run"] },
    git: { branch: "synthetic", commitSha: "abcdef1".padEnd(40, "0"), dirty: false },
    startedAt: at(12),
    completedAt: at(0),
    parentSessionId: refs.parentSessionId,
    relatedSessionIds: [refs.relatedSessionId],
    appliedKnowledgeIds: [refs.appliedKnowledgeId],
    contradictedKnowledgeIds: [refs.contradictedKnowledgeId],
    diagrams: [
      {
        title: "Synthetic",
        source: JSON.stringify({ version: 1, nodes: [{ id: "api", label: "API" }] }),
        kind: "architecture",
        formatVersion: 1,
      },
    ],
    maintainedKnowledgePages: ["architecture"],
    resolvedOutstandingItemIds: [refs.resolvedItemId],
    supersededOutstandingItemIds: [refs.supersededItemId],
  });
}

/**
 * The statements of the call that grow with the data, each its own scale case `finalizeSession (call): <name>` with a
 * known violation, by normalized text (whitespace runs to one space, the read probe's key) and compared whole: a
 * statement is in a case only when its text equals one listed here, so another statement that starts the same way is
 * not. Every other statement of the call outside the transaction is the case `finalizeSession (call)`, which is listed
 * nowhere and holds the growth rule. The transaction is not in any of them: the write gate holds it to the same work at
 * every tier, and inside the growth rule's factor its fixed work would hide that much growth of the rest (red team
 * statfree 2, L-1).
 */
export const CALL_STATEMENTS = /** @type {Record<string, string>} */ ({
  // KnowledgePageService.lateSessions, once per page of the project: the Sessions received since the page's last
  // review (#659 Phase 3, page_freshness).
  "late Sessions":
    "SELECT s.id, s.title, s.completed_at, s.work_summary_json, s.receipt_revision FROM sessions s INDEXED BY idx_sessions_project_receipt WHERE s.project_id = ? AND s.receipt_revision > ? AND s.receipt_revision > 0 AND s.receipt_revision <= ? AND s.voided_at IS NULL AND COALESCE(json_extract(verification_json, '$.status'), '') <> 'in_progress' AND s.completed_at <= ? AND (s.completed_at < ? OR ? IS NULL OR s.id <= ?) AND s.id NOT IN (SELECT value FROM json_each(?)) AND ( EXISTS ( SELECT 1 FROM json_each(?) c CROSS JOIN session_links l INDEXED BY sqlite_autoindex_session_links_2 WHERE l.session_id = s.id AND l.related_session_id = c.value AND l.removed_at IS NULL ) OR EXISTS ( SELECT 1 FROM json_each(?) c CROSS JOIN session_links l INDEXED BY sqlite_autoindex_session_links_2 WHERE l.session_id = c.value AND l.related_session_id = s.id AND l.removed_at IS NULL ) OR NOT (CASE WHEN json_valid(s.changed_files_json) THEN CASE WHEN json_type(s.changed_files_json) = 'array' THEN NOT EXISTS (SELECT 1 FROM json_each(s.changed_files_json) WHERE type <> 'text') AND (json_array_length(s.changed_files_json) > 0 OR s.changed_files_confirmed IS 1) ELSE 0 END ELSE 0 END) OR EXISTS ( SELECT 1 FROM json_each(CASE WHEN json_valid(s.changed_files_json) THEN s.changed_files_json ELSE '[]' END) f WHERE f.value IN (SELECT value FROM json_each(?)) ) ) ORDER BY s.receipt_revision ASC, s.id ASC LIMIT ?",
  // The page reminder's Sessions after the earliest page position of the project (#659 Phase 3, page_freshness).
  "Sessions after page positions":
    "SELECT id, completed_at FROM sessions sessions INDEXED BY idx_sessions_project_voided_completed WHERE project_id = ? AND voided_at IS NULL AND COALESCE(json_extract(verification_json, '$.status'), '') <> 'in_progress' AND completed_at >= ? ORDER BY completed_at ASC, id ASC",
  // KnowledgePageService.pagesForProjects: every page of the project (#659 Phase 3, page_freshness).
  "project pages":
    "SELECT k.* FROM json_each(?) ids CROSS JOIN knowledge_pages k INDEXED BY idx_knowledge_pages_project_slug ON k.project_id = ids.value ORDER BY k.project_id, k.created_at ASC, k.slug ASC",
  // findKnowledgeToReview: the project's Knowledge that shares a path key with a changed file, newest first (#612).
  "Knowledge to review":
    "SELECT k.id, k.title, k.updated_at, k.created_at, k.session_id, CASE WHEN octet_length(k.applies_to_json) > 2457902 THEN NULL ELSE COALESCE(k.applies_to_json, '[]') END AS applies_to_json FROM (SELECT DISTINCT a.knowledge_id AS id FROM json_each(?) wanted CROSS JOIN knowledge_applies a INDEXED BY idx_knowledge_applies_key ON a.key_hash = wanted.value AND a.status IN (?) AND a.project = (SELECT given_project.walk_seq FROM projects given_project INDEXED BY sqlite_autoindex_projects_1 WHERE given_project.id = ?)) candidate CROSS JOIN knowledge k INDEXED BY sqlite_autoindex_knowledge_1 ON k.id = candidate.id WHERE k.project_id = ? AND k.status = 'active' AND (k.session_id IS NULL OR k.session_id <> ?) AND NOT EXISTS (SELECT 1 FROM knowledge_feedback f WHERE f.knowledge_id = k.id AND f.session_id = ? AND f.reversed_at IS NULL AND (f.session_id IS NULL OR EXISTS ( SELECT 1 FROM sessions reporting_session INDEXED BY sqlite_autoindex_sessions_1 WHERE reporting_session.id = f.session_id AND reporting_session.voided_at IS NULL))) ORDER BY k.updated_at DESC, k.walk_seq DESC",
  // findKnowledgeToReview's walk back (selectNewlyInDoubt, sessionsSince): the project's Sessions since the Knowledge in
  // doubt was last confirmed, newest first, until one touched its path; costs the project's Sessions after that time,
  // which page_freshness does not bound (#659 Phase 3, the Knowledge review reminder). One text at every tier: the
  // required fragments are one JSON parameter.
  "Knowledge to review: Sessions since confirmation":
    "SELECT id, completed_at, CASE WHEN octet_length(changed_files_json) <= 1200602 THEN changed_files_json END AS changed_files_json FROM sessions WHERE project_id = ? AND voided_at IS NULL AND completed_at > ? AND id <> ? AND (? = 0 OR CASE WHEN NOT wi_list_search_charge(octet_length(changed_files_json)) OR EXISTS (SELECT 1 FROM json_each(?) WHERE instr(lower(changed_files_json), value) > 0) THEN 1 ELSE 0 END) ORDER BY completed_at DESC, id DESC",
  // OutstandingItemService's related pending items: the newest pending items of the project, at most W + 1 (#659,
  // P2-7), read newest first and scored in JS.
  "related pending items":
    "SELECT i.id, i.source_session_id, i.project_id, i.position, i.text, i.status, i.created_at, i.updated_at, i.walk_seq AS walk_seq, tracked_project.name AS project_name, s.title AS source_session_title, s.completed_at AS source_session_completed_at, lower(i.text) AS text_key, lower(s.title) AS title_key, lower(substr(s.summary, 1, 2000)) AS summary_key FROM outstanding_items i INDEXED BY idx_outstanding_items_project_status_walk CROSS JOIN sessions s INDEXED BY idx_sessions_id_project ON s.id = i.source_session_id AND s.project_id = +i.project_id CROSS JOIN projects tracked_project INDEXED BY sqlite_autoindex_projects_1 ON tracked_project.id = i.project_id WHERE i.project_id = ? AND i.status = 'pending' AND i.source_session_id <> ? AND s.voided_at IS NULL AND i.id NOT IN (SELECT value FROM json_each(?)) ORDER BY i.walk_seq DESC LIMIT ?",
  // The changed files of each related pending item's source Session (#659 Phase 2, P2-7).
  "related pending items' Session files":
    "SELECT s.id, CASE WHEN octet_length(s.changed_files_json) <= 1200602 THEN s.changed_files_json END AS changed_files_json FROM json_each(?) ids CROSS JOIN sessions s INDEXED BY sqlite_autoindex_sessions_1 ON s.id = ids.value",
});

const COUNTERS = ["executions", "rows", "sortedRows", "aggregatedRows", "bytes", "ms", "vmSteps"];

/**
 * A copy of the read probe's per-statement totals as they stand, to subtract from later ones.
 * @template {StatementTotals} Totals
 * @param {ReadonlyMap<string, Totals>} bySql
 * @returns {Map<string, Totals>}
 */
export function snapshotStatements(bySql) {
  return new Map([...bySql].map(([sql, totals]) => [sql, { ...totals }]));
}

/**
 * Per statement, the work in `later` that is not in `earlier` (snapshots of one probe's totals): a statement counts
 * each execution when it finishes, so the difference of the totals at BEGIN and at COMMIT is the transaction's work,
 * and the difference of the whole call's and the transaction's is the work outside it. Statements left with no
 * execution are dropped. One subtraction per counter and statement.
 * @template {StatementTotals} Totals
 * @param {ReadonlyMap<string, Totals>} later
 * @param {ReadonlyMap<string, Totals>} earlier
 * @returns {Map<string, Totals>}
 */
export function statementsSince(later, earlier) {
  const since = new Map();
  for (const [sql, totals] of later) {
    const before = earlier.get(sql);
    const left = { ...totals };
    for (const counter of COUNTERS)
      if (left[counter] !== undefined && before?.[counter] !== undefined) left[counter] -= before[counter];
    if (left.executions > 0) since.set(sql, left);
  }
  return since;
}

/**
 * The work of `statements` (the read probe's per-statement totals) summed as a scale case reads it.
 * @param {string} name
 * @param {StatementTotals[]} statements
 * @returns {CallCase}
 */
function workOf(name, statements) {
  /** @type {CallCase} */
  const work = { name, statements: 0, vmSteps: undefined, rows: 0, aggregatedRows: 0, bytes: 0, ms: 0 };
  for (const totals of statements) {
    work.statements += totals.executions;
    work.rows += totals.rows;
    work.aggregatedRows += totals.aggregatedRows;
    work.bytes += totals.bytes;
    work.ms += totals.ms;
    if (totals.vmSteps !== undefined) work.vmSteps = (work.vmSteps ?? 0) + totals.vmSteps;
  }
  return work;
}

/**
 * The call's per-statement totals outside its transaction (`bySql`, keyed by normalized text; `statementsSince`) as
 * scale cases: one per listed statement, then the rest. `missing` names the listed statements the call did not run:
 * their text changed or the read is gone, and the list must follow.
 * @param {ReadonlyMap<string, StatementTotals>} bySql
 * @param {Record<string, string>} [listed]
 * @returns {{ cases: CallCase[], missing: string[] }}
 */
export function splitCall(bySql, listed = CALL_STATEMENTS) {
  const texts = new Map(Object.entries(listed).map(([name, sql]) => [sql, name]));
  /** @type {CallCase[]} */
  const cases = [];
  /** @type {string[]} */
  const missing = [];
  for (const [name, sql] of Object.entries(listed)) {
    const totals = bySql.get(sql);
    if (!totals || totals.executions === 0) missing.push(name);
    else cases.push(workOf(`finalizeSession (call): ${name}`, [totals]));
  }
  const rest = [...bySql].filter(([sql]) => !texts.has(sql)).map(([, totals]) => totals);
  return { cases: [workOf("finalizeSession (call)", rest), ...cases], missing };
}
