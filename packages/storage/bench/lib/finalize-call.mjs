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
 * before the project's oldest Session (KNOWLEDGE_IN_DOUBT_CREATED_AT) as in a real file, so a review that read the
 * Sessions since then would read every one of the project (reviewDataState checks it). Returns their ids.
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
 * The data state the Knowledge review is measured in, as problems (none when it holds): the Knowledge in doubt was
 * created before the oldest Session of the project, so work that follows the Sessions since its confirmation would
 * show as growth, and the call listed it, so the review (findKnowledgeToReview) ran to its end.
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
    problems.push("The call did not list the Knowledge in doubt, so its review was not measured.");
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
  // KnowledgePageService.noArrivalsCheck, once per project with two or more pages that have unreviewed Sessions: the
  // minimum completion time of the Sessions received since each page's last review, which rules out the late Sessions
  // read of a page that cannot have one (#659 Phase 3, page_freshness).
  "late Sessions":
    "SELECT json_extract(span.value, '$[0]') AS reviewed, ( SELECT MIN(s.completed_at) FROM sessions s INDEXED BY idx_sessions_project_receipt WHERE s.project_id = ? AND s.receipt_revision > json_extract(span.value, '$[0]') AND s.receipt_revision > 0 AND s.receipt_revision <= json_extract(span.value, '$[1]') ) AS earliest FROM json_each(?) span ORDER BY span.key",
  // The page reminder's Sessions after the earliest page position of the project (#659 Phase 3, page_freshness).
  "Sessions after page positions":
    "SELECT id, completed_at FROM sessions sessions INDEXED BY idx_sessions_project_voided_completed WHERE project_id = ? AND voided_at IS NULL AND CASE CASE WHEN json_valid(verification_json) THEN json_extract(verification_json, '$.status') END WHEN 'passed' THEN CASE WHEN json_array_length(verification_json, '$.gaps') > 0 THEN 'partial' ELSE 'passed' END WHEN 'failed' THEN 'failed' WHEN 'in_progress' THEN 'in_progress' WHEN 'not_run' THEN 'not_run' ELSE 'not_supplied' END <> 'in_progress' AND completed_at >= ? ORDER BY completed_at ASC, id ASC",
  // KnowledgePageService.pagesForProjects: every page of the project (#659 Phase 3, page_freshness).
  "project pages":
    "SELECT k.* FROM json_each(?) ids CROSS JOIN knowledge_pages k INDEXED BY idx_knowledge_pages_project_slug ON k.project_id = ids.value ORDER BY k.project_id, k.created_at ASC, k.slug ASC",
  // The path projection's catch-up before the Knowledge hint: every Knowledge one of the changed files matches, for the
  // Session is the latest change of each. Its cost is the matches; the hint then reads only the Knowledge newly in doubt.
  "Knowledge that covers the changed files":
    "SELECT w.knowledge_id, w.project_id, w.own_session_id, w.project_name, w.root_path, w.patterns_json, w.baseline_at, w.latest_at, w.latest_walk_seq, w.latest_session_id, w.previous_at, w.previous_walk_seq, w.previous_session_id FROM (SELECT DISTINCT a.knowledge_id AS id FROM json_each(?) AS wanted CROSS JOIN knowledge_applies a INDEXED BY idx_knowledge_applies_key ON a.key_hash = wanted.value AND a.status IN (?, ?) AND a.project_id = ?) AS candidate CROSS JOIN knowledge_waiting w INDEXED BY sqlite_autoindex_knowledge_waiting_1 ON w.knowledge_id = candidate.id",
  // The same Knowledge, each given this Session as its latest change.
  "latest change of that Knowledge":
    "UPDATE knowledge_waiting AS w SET latest_at = json_extract(held.value, '$[1]'), latest_walk_seq = json_extract(held.value, '$[2]'), latest_session_id = json_extract(held.value, '$[3]'), previous_at = json_extract(held.value, '$[4]'), previous_walk_seq = json_extract(held.value, '$[5]'), previous_session_id = json_extract(held.value, '$[6]') FROM json_each(?) AS held WHERE w.knowledge_id = json_extract(held.value, '$[0]') AND (w.latest_at IS NOT json_extract(held.value, '$[1]') OR w.latest_walk_seq IS NOT json_extract(held.value, '$[2]') OR w.latest_session_id IS NOT json_extract(held.value, '$[3]') OR w.previous_at IS NOT json_extract(held.value, '$[4]') OR w.previous_walk_seq IS NOT json_extract(held.value, '$[5]') OR w.previous_session_id IS NOT json_extract(held.value, '$[6]'))",
  // OutstandingItemService's related pending items (#659): every pending item of the project, scored in JS.
  "related pending items":
    "SELECT i.id, i.source_session_id, i.position, i.text FROM (SELECT p.id AS value FROM (SELECT p.id FROM projects p INDEXED BY idx_projects_status_id WHERE p.status = 'tracked' AND p.id = ?) p ORDER BY p.id LIMIT -1) tracked CROSS JOIN outstanding_items i INDEXED BY idx_outstanding_items_project_status_walk ON i.project_id = tracked.value WHERE i.status = 'pending'",
  // The title, summary and changed files of each source Session with pending items, read once.
  "related pending items' Session files":
    "SELECT s.id, s.completed_at, s.title AS title, substr(s.summary, 1, 2000) AS summary, CASE WHEN octet_length(s.changed_files_json) <= 1200602 THEN s.changed_files_json END AS files FROM (SELECT DISTINCT i.project_id, i.source_session_id FROM (SELECT p.id AS value FROM (SELECT p.id FROM projects p INDEXED BY idx_projects_status_id WHERE p.status = 'tracked' AND p.id = ?) p ORDER BY p.id LIMIT -1) tracked CROSS JOIN outstanding_items i INDEXED BY idx_outstanding_items_project_status ON i.project_id = tracked.value WHERE i.status = 'pending' AND i.source_session_id <> ?) source CROSS JOIN sessions s INDEXED BY idx_sessions_id_project ON s.id = source.source_session_id AND s.project_id = +source.project_id WHERE s.voided_at IS NULL",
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
