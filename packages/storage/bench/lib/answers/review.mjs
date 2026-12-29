/*
 * What waits for a person: the attention list, what an Agent may review, one Knowledge's history and the Knowledge a
 * proposal is compared with. What each counts comes from the tables a person's writes fill; the shapes it is asked in
 * are the projects left tracked (lib/answer-shapes.mjs). What the attention list shows is at most one page, so the
 * numbers of shown things are read off the page itself: it can only be shorter than the page, never longer.
 */
import { TRACKED, countOf } from "../answer-facts.mjs";
import {
  TELLING_SESSION,
  anchorOf,
  covers,
  knowledgeOf,
  reportsByKnowledge,
  standingOf,
  waitingKnowledge,
} from "./judgements.mjs";

/**
 * @typedef {import("node:sqlite").DatabaseSync} DatabaseSync
 * @typedef {import("../answer-facts.mjs").AnswerFacts} AnswerFacts
 * @typedef {import("../answer-shapes.mjs").Store} Store
 * @typedef {import("../answer-shapes.mjs").ScaleRefs} ScaleRefs
 * @typedef {import("../answer-shapes.mjs").AnswerControls} AnswerControls
 * @typedef {import("../answer-shapes.mjs").AnswerRead} AnswerRead
 * @typedef {import("../answer-shapes.mjs").AnswerShape} AnswerShape
 * @typedef {{ kind: string, reason: string, projectId?: string, sourceId?: string, preview?: Array<{ sourceId: string }> }} AttentionItem
 */

/** The history reads the Sessions of this many changed paths at a time. */
const PATHS_PER_READ = 500;
/** A project with this many active Knowledge or fewer is given to the Agent whole, and nothing is counted. */
const KNOWLEDGE_GIVEN_WHOLE = 300;

/**
 * What waits in the tracked projects.
 * @param {DatabaseSync} db
 * @returns {AnswerFacts}
 */
function waitingFacts(db) {
  const decisions = `FROM session_decisions d JOIN sessions s ON s.id = d.session_id
    WHERE d.project_id IN ${TRACKED} AND d.origin = 'agent_autonomous' AND d.review_status = 'pending'
      AND d.retired_at IS NULL AND s.voided_at IS NULL`;
  const { contradicted, stale } = waitingKnowledge(db);
  const projectsOf = (/** @type {Array<{ project: string }>} */ list) =>
    new Set(list.map(({ project }) => project)).size;
  return {
    projects: countOf(db, `SELECT COUNT(*) FROM ${TRACKED}`),
    decisions: countOf(db, `SELECT COUNT(*) ${decisions}`),
    decisionProjects: countOf(db, `SELECT COUNT(DISTINCT d.project_id) ${decisions}`),
    contradicted: contradicted.length,
    contradictedProjects: projectsOf(contradicted),
    stale: stale.length,
    staleProjects: projectsOf(stale),
  };
}

/**
 * What an Agent may review: beside what waits, the proposals, and every contradiction reported, of any project.
 * @param {DatabaseSync} db
 * @returns {AnswerFacts}
 */
function agentReviewFacts(db) {
  const tracked = new Set(knowledgeOf(db, `project_id IN ${TRACKED}`).map(({ id }) => id));
  const against = [...reportsByKnowledge(db)].filter(
    ([id, reports]) => tracked.has(id) && reports.some(({ contradicts }) => contradicts),
  );
  return {
    ...waitingFacts(db),
    // The confirmations each contradiction is compared with.
    comparedConfirmations: against.flatMap(([, reports]) => reports).filter(({ contradicts }) => !contradicts).length,
    // What a contradiction was reported against is looked at whether or not it was confirmed since.
    reportedHere: countOf(
      db,
      `SELECT COUNT(DISTINCT f.knowledge_id) FROM knowledge_feedback f JOIN knowledge k ON k.id = f.knowledge_id
        WHERE f.kind = 'contradicted' AND f.reversed_at IS NULL AND k.status = 'active' AND k.project_id IN ${TRACKED}`,
    ),
    proposed: countOf(
      db,
      `SELECT COUNT(*) FROM knowledge_candidates WHERE status = 'proposed' AND project_id IN ${TRACKED}`,
    ),
    reported: countOf(
      db,
      "SELECT COUNT(DISTINCT knowledge_id) FROM knowledge_feedback WHERE kind = 'contradicted' AND reversed_at IS NULL",
    ),
  };
}

/**
 * How often the Knowledge these items show was confirmed.
 * @param {DatabaseSync} db
 * @param {AttentionItem[]} items
 */
function confirmationsOf(db, items) {
  const known = reportsByKnowledge(db);
  const shown = items.flatMap(({ preview, sourceId }) => preview?.map((one) => one.sourceId) ?? [sourceId]);
  return shown.flatMap((id) => known.get(String(id)) ?? []).filter(({ contradicts }) => !contradicts).length;
}

/**
 * What the attention list counts, and what the page it answered shows.
 * @param {DatabaseSync} db
 * @param {AttentionItem[]} items
 * @returns {AnswerFacts}
 */
function attentionFacts(db, items) {
  const shown = (/** @type {string} */ kind, /** @type {string} */ reason) =>
    items.filter((item) => item.kind === kind && item.reason === reason);
  const previews = (/** @type {AttentionItem[]} */ list) =>
    list.reduce((sum, { preview }) => sum + (preview?.length ?? 1), 0);
  // A group's newest one is read with every project's; the others are read group by group.
  const walked = (/** @type {AttentionItem[]} */ list) => list.filter(({ preview }) => (preview?.length ?? 1) > 1);
  const [review, stale, decisions] = [
    shown("knowledge", "review"),
    shown("knowledge", "stale"),
    shown("decision", "pending"),
  ];
  const pageProjects = new Set(items.filter(({ kind }) => kind === "knowledge_page").map(({ projectId }) => projectId));
  const failed = `FROM report_synthesis_requests WHERE status = 'failed' AND`;
  const pages = `FROM knowledge_pages p WHERE p.project_id IN ${TRACKED}`;
  const waits = waitingFacts(db);
  return {
    ...waits,
    // The read of the shown Knowledge weighs each against the tracked projects; with none shown it does not run.
    weighedProjects: review.length + stale.length > 0 ? waits.projects : 0,
    scopes: countOf(db, `SELECT COUNT(*) + 1 FROM ${TRACKED}`),
    failedRequests: countOf(db, `SELECT COUNT(*) ${failed} (project_id IS NULL OR project_id IN ${TRACKED})`),
    failedProjects: countOf(db, `SELECT COUNT(DISTINCT project_id) ${failed} project_id IN ${TRACKED}`),
    pagedProjects: countOf(db, `SELECT COUNT(DISTINCT p.project_id) ${pages}`),
    citingPages: countOf(
      db,
      `SELECT COUNT(*) ${pages} AND EXISTS (SELECT 1 FROM json_each(p.sections_json) section
         WHERE json_array_length(section.value, '$.sourceSessionIds') > 0)`,
    ),
    shownReview: previews(review),
    walkedReviewGroups: walked(review).length,
    furtherReview: previews(review) - review.length,
    shownConfirmations: confirmationsOf(db, review),
    shownStale: previews(stale),
    walkedStaleGroups: walked(stale).length,
    shownDecisions: previews(decisions),
    walkedDecisionGroups: walked(decisions).length,
    shownPageProjects: pageProjects.size,
    // A page of these projects was written before their Sessions, so every one of them follows it.
    shownPageSessions: countOf(
      db,
      `SELECT COUNT(*) FROM json_each(?) shown JOIN sessions s ON s.project_id = shown.value AND s.voided_at IS NULL
          AND COALESCE(json_extract(s.verification_json, '$.status'), '') <> 'in_progress'`,
      JSON.stringify([...pageProjects]),
    ),
  };
}

/**
 * What the history of a Knowledge compares: the paths and the Sessions since it was last confirmed.
 * @param {DatabaseSync} db
 * @param {string} knowledgeId
 * @returns {AnswerFacts}
 */
function historyFacts(db, knowledgeId) {
  const [one] = knowledgeOf(db, "id = ?", knowledgeId);
  if (one === undefined) throw new Error(`No active Knowledge ${knowledgeId}.`);
  const { confirmed } = standingOf(reportsByKnowledge(db).get(knowledgeId) ?? []);
  const later = [one.project, confirmed > one.createdAt ? confirmed : one.createdAt, one.ownSession];
  const since = "s.project_id = ? AND s.completed_at > ? AND s.id IS NOT ?";
  const changes = db
    .prepare(
      `SELECT s.id AS session, lower(file.value) AS path FROM sessions s, json_each(s.changed_files_json) file
        WHERE ${since} AND ${TELLING_SESSION} ORDER BY s.completed_at, s.walk_seq`,
    )
    .all(...later)
    .map(({ session, path }) => ({ session, path: String(path) }));
  const anchors = one.appliesTo.map(anchorOf);
  const paths = new Set(changes.map(({ path }) => path));
  const covered = (/** @type {string} */ path) => one.appliesTo.some((pattern) => covers(pattern, path));
  const matched = [...paths].filter(covered).length;
  const coveredChanges = changes.filter(({ path }) => covered(path));
  const latest = coveredChanges.at(-1)?.session;
  // The paths are read only when one of them changed since, and the Sessions of many files only for a rule of a path.
  const reads = matched > 0;
  return {
    laterPaths: reads ? paths.size : 0,
    namedPaths: reads ? [...paths].filter((path) => anchors.some((anchor) => path.includes(anchor))).length : 0,
    matchedPaths: matched,
    pathReads: Math.ceil(matched / PATHS_PER_READ),
    laterChanges: coveredChanges.length,
    latestPaths: changes.filter(({ session }) => session === latest).length,
    laterSessions:
      one.appliesTo.length === 0
        ? 0
        : countOf(
            db,
            `SELECT COUNT(*) FROM sessions s WHERE ${since} AND s.voided_at IS NULL`,
            .../** @type {string[]} */ (later),
          ),
  };
}

/** @param {Store} store @param {{ root: string }} project @param {string} knowledgeId @returns {AnswerRead} */
const history = (store, { root }, knowledgeId) => ({
  read: () => store.getKnowledgeHistory({ projectRoot: root, knowledgeId }),
  facts: () => historyFacts(store.databaseHandle, knowledgeId),
  answered: () => ({}),
});

/**
 * The Knowledge a request's proposals are compared with. A project with few is given whole, and nothing is counted.
 * @param {Store} store
 * @param {string} requestId
 * @returns {AnswerRead}
 */
const candidateContext = (store, requestId) => ({
  read: () => store.getKnowledgeCandidateContext({ requestId }),
  facts: () => {
    const knowledge = countOf(
      store.databaseHandle,
      `SELECT COUNT(*) FROM knowledge k JOIN knowledge_candidate_requests r ON r.project_id = k.project_id
        WHERE r.id = ? AND k.status = 'active'`,
      requestId,
    );
    return { countedKnowledge: knowledge > KNOWLEDGE_GIVEN_WHOLE ? knowledge : 0 };
  },
  answered: () => ({}),
});

/**
 * What waits in every tracked project. Which projects are tracked is what gives these another shape.
 * @param {Store} store
 * @returns {Record<string, AnswerRead>}
 */
export function reviewStoreReads(store) {
  return {
    attention: {
      read: () => store.getAttention({}),
      facts: ({ items }) => attentionFacts(store.databaseHandle, items),
      answered: () => ({}),
    },
    "agentReview.pending": {
      read: () => store.listAgentReviewPending(),
      facts: () => agentReviewFacts(store.databaseHandle),
      answered: () => ({}),
    },
  };
}

/**
 * The scale case of each of these reads.
 * @param {Store} store
 * @param {ScaleRefs} refs
 * @param {string} candidateRequestId
 * @returns {Record<string, AnswerRead>}
 */
export function reviewCases(store, refs, candidateRequestId) {
  return {
    ...reviewStoreReads(store),
    "knowledge.history": history(store, refs.projects[0], refs.knowledge0),
    "candidates.context": candidateContext(store, candidateRequestId),
  };
}

/**
 * The history of other Knowledge, and the proposals of other projects.
 * @param {Store} store
 * @param {ScaleRefs} refs
 * @param {AnswerControls} controls
 * @returns {Record<string, AnswerShape[]>}
 */
export function reviewShapes(store, refs, { judged, candidateRequestIds }) {
  const generated = [
    ...[1, 2, 3, 5].map((index) => [0, index]),
    ...[
      [1, 0],
      [1, 1],
      [2, 0],
      [3, 4],
    ],
  ].map(([project, index]) => ({
    shape: `Knowledge ${index} of project ${project}`,
    ...history(store, refs.projects[project], `k-${project}-${index}`),
  }));
  const judgedKnowledge = knowledgeOf(store.databaseHandle, "project_id = ?", judged.id).map(({ id }, index) => ({
    shape: `judged Knowledge ${index}`,
    ...history(store, judged, id),
  }));
  return {
    "knowledge.history": [...generated, ...judgedKnowledge],
    "candidates.context": candidateRequestIds.map((id, index) => ({
      shape: `request ${index} asked again`,
      ...candidateContext(store, id),
    })),
  };
}
