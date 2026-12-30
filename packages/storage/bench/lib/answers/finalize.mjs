/*
 * The statements of a whole finalizeSession call that follow the project's data (lib/finalize-call.mjs,
 * CALL_STATEMENTS): what each counts, from the tables a person's writes fill, once the call has written its Session.
 */
import { countOf } from "../answer-facts.mjs";
import { finalizeInput, prepareFinalizeReferences } from "../finalize-call.mjs";
import { anchorOf, covers, judged, knowledgeOf } from "./judgements.mjs";

/**
 * @typedef {import("node:sqlite").DatabaseSync} DatabaseSync
 * @typedef {import("../answer-facts.mjs").AnswerFacts} AnswerFacts
 * @typedef {import("../answer-shapes.mjs").Store} Store
 * @typedef {import("../answer-shapes.mjs").ScaleRefs} ScaleRefs
 * @typedef {import("../answer-shapes.mjs").AnswerControls} AnswerControls
 * @typedef {import("./judgements.mjs").JudgedKnowledge} JudgedKnowledge
 * @typedef {{ sessionId: string, projectId: string }} FinalizedCall
 * @typedef {{ shape: string, projectId: string, prepare: () => () => any }} FinalizeShape `prepare` writes what the call refers to and returns the call
 */

/** The finalize of a control project takes an index no sample of the bench uses, so its records are its own. */
const FIRST_CONTROL_INDEX = 101;
/** The rules nobody's work touched yet that the project "few" gets, so that a first change is counted more than once. */
const UNTOUCHED_RULES = 3;

/**
 * How the Knowledge a Session's files fall under stood before it: with an earlier change since its confirmation or
 * without, contradicted or not.
 * @param {DatabaseSync} db
 * @param {{ id: string, at: string }} session
 * @param {JudgedKnowledge[]} covered
 * @returns {AnswerFacts}
 */
function changeFacts(db, session, covered) {
  const states = judged(db, covered, session.id)
    .filter(({ since }) => session.at > since)
    .map(({ contradicted, changed }) => (changed ? (contradicted ? "contradicted" : "changed") : "first"));
  const count = (/** @type {string} */ state) => states.filter((one) => one === state).length;
  return {
    firstChanges: count("first"),
    furtherChanges: count("changed"),
    contradictedChanges: count("contradicted"),
  };
}

/**
 * What the call reads of the project, counted right after it.
 * @param {DatabaseSync} db
 * @param {FinalizedCall} call
 * @returns {AnswerFacts}
 */
export function finalizeFacts(db, { sessionId, projectId }) {
  const session = db.prepare("SELECT completed_at AS at FROM sessions WHERE id = ?").get(sessionId);
  if (session === undefined) throw new Error("The measured finalize left no Session.");
  const files = db
    .prepare("SELECT lower(file.value) AS path FROM sessions s, json_each(s.changed_files_json) file WHERE s.id = ?")
    .all(sessionId)
    .map(({ path }) => String(path));
  const parts = new Set(files.flatMap((path) => path.split("/")));
  const knowledge = knowledgeOf(db, "project_id = ?", projectId);
  const named = knowledge.filter(({ appliesTo }) => appliesTo.some((pattern) => parts.has(anchorOf(pattern))));
  const covered = named.filter(({ appliesTo }) =>
    appliesTo.some((pattern) => files.some((path) => covers(pattern, path))),
  );
  const pending = `FROM outstanding_items i JOIN sessions s ON s.id = i.source_session_id
    WHERE i.project_id = ? AND i.status = 'pending' AND s.voided_at IS NULL AND s.id <> ?`;
  return {
    namedKnowledge: named.length,
    ...changeFacts(db, { id: sessionId, at: String(session.at) }, covered),
    otherItems: countOf(db, `SELECT COUNT(*) ${pending}`, projectId, sessionId),
    otherSources: countOf(db, `SELECT COUNT(DISTINCT s.id) ${pending}`, projectId, sessionId),
  };
}

/**
 * Rules for a file no Session touched but the one about to be written.
 * @param {Store} store
 * @param {string} projectRoot
 * @param {string} path
 */
function addUntouchedRules(store, projectRoot, path) {
  for (let index = 0; index < UNTOUCHED_RULES; index += 1) {
    const { outcome } = store.recordKnowledge(
      {
        projectRoot,
        idempotencyKey: `untouched-control-${index}`,
        kind: "gotcha",
        title: `Untouched control ${index}`,
        body: "Synthetic Knowledge of a file nobody changed.",
        appliesTo: [path],
      },
      "agent",
    );
    if (outcome !== "knowledge_recorded") throw new Error(`Could not record the untouched rule (${outcome}).`);
  }
}

/**
 * One finalize of the bench's input in another project each: what it needs is written by `prepare`.
 * @param {Store} store
 * @param {ScaleRefs} refs
 * @param {AnswerControls} controls
 * @returns {FinalizeShape[]}
 */
export function finalizeShapes(store, refs, controls) {
  const { projects } = refs;
  const { few, crowded, empty } = controls;
  /** @type {Array<[shape: string, project: { id: string, root: string }]>} */
  const written = [
    ["the case after the control projects", projects[0]],
    ["another project", projects[1]],
    ["a third project", projects[2]],
    ["a fourth project", projects[3]],
    ["a sixth project", projects[5]],
    ["few Sessions", few],
    ["judged records", controls.judged],
    ["a crowded week", crowded],
    ["no Session", empty],
  ];
  return written.map(([shape, { id, root }], order) => ({
    shape,
    projectId: id,
    prepare: () => {
      const index = FIRST_CONTROL_INDEX + order;
      const references = prepareFinalizeReferences(store, root, index);
      if (id === few.id) addUntouchedRules(store, root, references.reviewPath);
      return () => store.finalizeSession(finalizeInput(root, index, references));
    },
  }));
}
