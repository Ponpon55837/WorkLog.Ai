/*
 * The projects the shapes of a read's answer need and the generated scale data lacks (lib/answer-shapes.mjs).
 */

/**
 * @typedef {import("../../src/index.js").WorkIntelligenceStore} Store
 * @typedef {{ fewId: string, emptyId: string, sharingSessionId: string, aloneSessionId: string }} AnswerControls
 */

/** A word that only the Sessions of `addAnswerControls` hold. */
export const RARE_WORD = "quokka";

/**
 * Adds what the generated data lacks: a project with a few Sessions (no link, no live Evidence, no active Knowledge,
 * one file that two of them share) and one with no Session. The few hold one withdrawn record of each kind as well (a
 * voided Session with its Evidence, an archived Knowledge), so a total that forgets to leave them out is off by one.
 * Written after the scale cases and the finalize samples were measured, so it moves none of them. The projections must
 * be settled after it.
 * @param {Store} store
 * @param {(name: string) => string} rootOf an existing directory for a project of this name
 * @returns {AnswerControls}
 */
export function addAnswerControls(store, rootOf) {
  const [few, empty] = ["few", "empty"].map((name) => {
    const project = store.addProject(`Answer control ${name}`, rootOf(name));
    store.updateProject(project.id, { status: "tracked" });
    return project;
  });
  const sharing = finalizeControl(store, few.rootPath, 0, ["control/shared.ts", "control/own-0.ts"]);
  finalizeControl(store, few.rootPath, 1, ["control/shared.ts", "control/own-1.ts"]);
  const alone = finalizeControl(store, few.rootPath, 2, ["control/alone.ts"]);
  const withdrawn = finalizeControl(store, few.rootPath, 3, ["control/shared.ts"]);
  store.attachEvidence({ sessionId: withdrawn, kind: "test", reference: "answer-control" });
  store.setSessionVoid({ sessionId: withdrawn, voided: true, reason: "A withdrawn control." });
  archiveControlKnowledge(store, few.rootPath);
  return { fewId: few.id, emptyId: empty.id, sharingSessionId: sharing, aloneSessionId: alone };
}

/**
 * Finalizes one Session of the control project and returns its id.
 * @param {Store} store
 * @param {string} projectRoot
 * @param {number} index
 * @param {string[]} changedFiles
 * @returns {string}
 */
function finalizeControl(store, projectRoot, index, changedFiles) {
  const result = store.finalizeSession({
    projectRoot,
    idempotencyKey: `answer-control-${index}`,
    title: `Answer control ${index} ${RARE_WORD}`,
    summary: "A Session of the control project.",
    changedFiles,
    verification: { status: "passed", summary: "synthetic" },
  });
  if (result.outcome !== "finalized") throw new Error(`Could not add answer control Session ${index}.`);
  return result.session.id;
}

/**
 * Records one Knowledge of the control project and archives it. It does not hold the rare word: recall's index keeps an
 * archived Knowledge, so its matches would no longer be the texts it ranks (lib/answer-facts.mjs, recallFacts).
 * @param {Store} store
 * @param {string} projectRoot
 */
function archiveControlKnowledge(store, projectRoot) {
  const recorded = store.recordKnowledge({
    projectRoot,
    idempotencyKey: "answer-control",
    kind: "pattern",
    title: "Answer control",
    body: "An archived Knowledge of the control project.",
  });
  if (recorded.outcome !== "knowledge_recorded") throw new Error("Could not add the answer control Knowledge.");
  store.updateKnowledge({ projectRoot, knowledgeId: recorded.knowledge.id, status: "archived" });
}
