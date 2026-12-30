/*
 * The projects the shapes of a read's answer need and the generated scale data lacks (lib/answer-shapes.mjs).
 */

/**
 * @typedef {import("../../src/index.js").WorkIntelligenceStore} Store
 * @typedef {import("@work-intelligence/core").FinalizeSessionInput} FinalizeSessionInput
 * @typedef {{ id: string, root: string }} ControlProject
 * @typedef {{ few: ControlProject, empty: ControlProject, judged: ControlProject, crowded: ControlProject, busy: ControlProject, largest: ControlProject, paged: ControlProject & { sessionId: string, pageId: string, newPageId: string }, candidateRequestIds: string[], sharingSessionId: string, aloneSessionId: string, judgedSessionId: string, days: { passed: string, failed: string, broad: string } }} AnswerControls `days`: when the control Sessions completed, the failed ones and the one of many files each on a day of their own
 */

/** A word that only the Sessions of the project "few" hold. */
export const RARE_WORD = "quokka";
/** A file that two Sessions of the project "few" changed. */
export const SHARED_PATH = "control/shared.ts";
/** The file every Session of the project "judged" changed, two of them in another spelling. */
export const JUDGED_PATH = "control/judged.ts";
export const OTHER_SPELLING = "Control/Judged.ts";
/** One of the 20 other files of the one Session there that changed more files than a hotspot counts. */
export const BROAD_PATH = "control/broad.ts";
/** The Knowledge of the project "judged", each by the one word only it holds. */
export const JUDGED_WORD = "narwhal";
export const WITHDRAWN_WORD = "okapi";
export const UNJUDGED_WORD = "numbat";

/** The word every Session of the project "crowded" holds in its title, and the file they changed, half in each spelling. */
export const CROWDED_WORD = "wombat";
export const CROWDED_PATH = "control/crowded.ts";
export const OTHER_CROWDED_PATH = "Control/Crowded.ts";
/** The word every Session of the project "busy" holds in its title. */
export const BUSY_WORD = "dugong";
/** The word of each raw text of those Sessions, by how many of them hold a copy of it. */
export const COPIED_WORDS = { most: "marmot", some: "tapir", one: "jerboa" };
/** The word every section of the largest raw texts holds. */
export const LARGEST_WORD = "capybara";
/** The largest number of hits a recall shows (packages/schema, recall's limit). */
export const MOST_HITS = 20;

const CROWD = 500;
/** The first instant of a week of the text index (weeks from 1970-01-01), before any other Session. */
const CROWDED_WEEK = Date.parse("2020-06-04T00:00:00.000Z");
const BUSY = 20_000;
/** The first instant of the week after it. */
const BUSY_WEEK = CROWDED_WEEK + 7 * 86_400_000;
const HANDOFF_CHARACTERS = 200_000;
const DAY_MS = 86_400_000;
/** Sorts after every id a store makes (version 4). */
const LAST_PROJECT_ID = "ffffffff-ffff-4fff-bfff-ffffffffffff";
/** @type {FinalizeSessionInput["verification"]} */
const FAILED = { status: "failed", summary: "synthetic" };

/**
 * Adds what the generated data lacks: a project with a few Sessions, one with no Session, one whose records people
 * judged, three of the most a store holds of one thing (a week, a text, a file, a document), and one with pages. Written
 * after the scale cases and the finalize samples were measured, so it moves none of them. The projections must be
 * settled after it.
 * @param {Store} store
 * @param {(name: string) => string} rootOf an existing directory for a project of this name
 * @returns {AnswerControls}
 */
export function addAnswerControls(store, rootOf) {
  const [few, empty, judged, crowded, busy, largest, paged] = [
    ...["few", "empty", "judged", "crowded", "busy", "largest", "paged"],
  ].map((name) => {
    const project = store.addProject(`Answer control ${name}`, rootOf(name));
    store.updateProject(project.id, { status: "tracked" });
    return { id: project.id, root: project.rootPath };
  });
  // The project with no Session comes last in every index by project: a seek for it finds no row, which costs less than
  // one that finds the row of the next project. Left to a random id, only some of the tiers would hold such a seek.
  store.databaseHandle.prepare("UPDATE projects SET id = ? WHERE id = ?").run(LAST_PROJECT_ID, empty.id);
  empty.id = LAST_PROJECT_ID;
  const { sharing, alone } = addFewSessions(store, few.root);
  const [reported] = addJudgedKnowledge(store, judged.root);
  const [passed, failed, broad] = [0, 1, 2].map((days) => new Date(Date.now() - days * DAY_MS).toISOString());
  const judgedSession = addJudgedSessions(store, judged.root, reported, { failed, broad });
  addCrowdedWeek(store, crowded.root);
  addBusyWeek(store, busy.root);
  addLargestDocuments(store, largest.root);
  const pages = addPages(store, paged.root);
  return {
    few,
    empty,
    judged,
    crowded,
    busy,
    largest,
    paged: { ...paged, ...pages },
    candidateRequestIds: askAgainForCandidates(store),
    sharingSessionId: sharing.id,
    aloneSessionId: alone.id,
    judgedSessionId: judgedSession.id,
    days: { passed: passed.slice(0, 10), failed: failed.slice(0, 10), broad: broad.slice(0, 10) },
  };
}

/**
 * A few Sessions: no link, no live Evidence, no active Knowledge, one file that two of them share. They hold one
 * withdrawn record of each kind as well (a voided Session with its Evidence, an archived Knowledge), so a total that
 * forgets to leave them out is off by one. The archived Knowledge does not hold the rare word: recall's index keeps it,
 * so its matches would no longer be the texts it ranks (lib/answer-facts.mjs, recallFacts).
 * @param {Store} store
 * @param {string} projectRoot
 */
function addFewSessions(store, projectRoot) {
  const [sharing, , alone, withdrawn] = [
    [SHARED_PATH, "control/own-0.ts"],
    [SHARED_PATH, "control/own-1.ts"],
    ["control/alone.ts"],
    [SHARED_PATH],
  ].map((changedFiles, index) =>
    finalizeControl(store, projectRoot, { title: `Answer control ${index} ${RARE_WORD}`, changedFiles }),
  );
  store.attachEvidence({ sessionId: withdrawn.id, kind: "test", reference: "answer-control" });
  store.setSessionVoid({ sessionId: withdrawn.id, voided: true, reason: "A withdrawn control." });
  const archived = recordControl(store, projectRoot, { title: "Answer control" });
  store.updateKnowledge({ projectRoot, knowledgeId: archived, status: "archived" }, "agent");
  return { sharing, alone };
}

/**
 * The Knowledge of `JUDGED_WORD`, for the Sessions to report on, the one of `WITHDRAWN_WORD`, whose only confirmation
 * was withdrawn, and the one of `UNJUDGED_WORD`, which nobody judged. The first is a rule for the Sessions' file, the
 * second for a file of the same name in another folder. Returns their ids.
 * @param {Store} store
 * @param {string} projectRoot
 */
function addJudgedKnowledge(store, projectRoot) {
  const ids = [
    { word: JUDGED_WORD, appliesTo: [JUDGED_PATH] },
    { word: WITHDRAWN_WORD, appliesTo: ["elsewhere/judged.ts"] },
    { word: UNJUDGED_WORD },
  ].map(({ word, appliesTo }) => recordControl(store, projectRoot, { title: `Judged control ${word}`, appliesTo }));
  store.updateKnowledge({ projectRoot, knowledgeId: ids[1], confirm: true }, "agent");
  // A person withdraws a confirmation by undoing the review that made it; the row it leaves is this one.
  store.databaseHandle
    .prepare("UPDATE knowledge_feedback SET reversed_at = occurred_at WHERE knowledge_id = ?")
    .run(ids[1]);
  return ids;
}

/**
 * The Sessions of one file: the two oldest but one failed, with pending items, under enough passed ones that the
 * history looks for them below its list; three report on `knowledgeId`, one of them against it; two wrote the path in
 * another letter case, one changed many files and one took a decision. Returns the last one, which passed.
 * @param {Store} store
 * @param {string} projectRoot
 * @param {string} knowledgeId
 * @param {{ failed: string, broad: string }} completedAt
 */
function addJudgedSessions(store, projectRoot, knowledgeId, { failed, broad }) {
  const failure = { verification: FAILED, completedAt: failed };
  const manyFiles = [JUDGED_PATH, BROAD_PATH, ...Array.from({ length: 19 }, (_, index) => `control/more-${index}.ts`)];
  /** @type {Array<Partial<FinalizeSessionInput>>} */
  const inputs = [
    { ...failure, workSummary: leaving("Judge the first.", "Judge the second.") },
    { ...failure, workSummary: leaving("Judge the third.") },
    { appliedKnowledgeIds: [knowledgeId], changedFiles: [OTHER_SPELLING] },
    { appliedKnowledgeIds: [knowledgeId], changedFiles: [OTHER_SPELLING] },
    { contradictedKnowledgeIds: [knowledgeId] },
    { changedFiles: manyFiles, completedAt: broad },
    { workSummary: { ...leaving(), decisions: ["Judge the rest."] } },
  ];
  const sessions = inputs.map((input, index) =>
    finalizeControl(store, projectRoot, { title: `Judged control ${index}`, changedFiles: [JUDGED_PATH], ...input }),
  );
  return sessions[sessions.length - 1];
}

/**
 * One week of many Sessions that share what a store may hold many times: a word, a file in two spellings and a raw
 * text. They completed in another order than they were written in, as Sessions written later about an earlier time.
 * @param {Store} store
 * @param {string} projectRoot
 */
function addCrowdedWeek(store, projectRoot) {
  for (let index = 0; index < CROWD; index += 1) {
    const word = index === 0 ? COPIED_WORDS.one : index % 5 === 0 ? COPIED_WORDS.some : COPIED_WORDS.most;
    finalizeControl(store, projectRoot, {
      title: `Crowded control ${index} ${CROWDED_WORD}`,
      changedFiles: [index % 2 === 0 ? CROWDED_PATH : OTHER_CROWDED_PATH],
      completedAt: new Date(CROWDED_WEEK + ((index * 7) % CROWD) * 60_000).toISOString(),
      handoffPath: "HANDOFF.md",
      handoffContent: `# Copied\n\nThe ${word} text.`,
    });
  }
}

/**
 * One week in which every one of many Sessions holds the word, completed in another order than they were written in: the
 * first through the product, the others copied from it as rows.
 * @param {Store} store
 * @param {string} projectRoot
 */
function addBusyWeek(store, projectRoot) {
  const completedAt = (/** @type {number} */ index) =>
    new Date(BUSY_WEEK + ((index * 7) % BUSY) * 30_000).toISOString();
  const { id } = finalizeControl(store, projectRoot, {
    title: `Busy control ${BUSY_WORD}`,
    completedAt: completedAt(0),
  });
  const db = store.databaseHandle;
  const assigned = new Set(["walk_seq", "change_seq", "content_seq", "vv"]);
  const columns = /** @type {Array<{ name: string, hidden: number }>} */ (
    /** @type {unknown} */ (db.prepare("PRAGMA table_xinfo(sessions)").all())
  ).flatMap(({ name, hidden }) => (hidden || assigned.has(name) ? [] : [name]));
  /** @type {Record<string, string>} */
  const changed = { id: "?1", idempotency_key: "?1", completed_at: "?2" };
  const copy = db.prepare(
    `INSERT INTO sessions (${columns.join(", ")})
     SELECT ${columns.map((name) => changed[name] ?? name).join(", ")} FROM sessions WHERE id = ?3`,
  );
  db.exec("BEGIN");
  for (let index = 1; index < BUSY; index += 1) copy.run(`busy-control-${index}`, completedAt(index), id);
  db.exec("COMMIT");
}

/**
 * As many Sessions as a recall shows, each with the largest handoff an Agent may send, in sections of about 1,000
 * characters that all hold the word and differ from one another.
 * @param {Store} store
 * @param {string} projectRoot
 */
function addLargestDocuments(store, projectRoot) {
  for (let index = 0; index < MOST_HITS; index += 1) {
    const section = (/** @type {number} */ at) =>
      `# Section ${at}\n\nThe ${LARGEST_WORD} of ${index} at ${at}. `.padEnd(990, "Synthetic text. ");
    const sections = Array.from({ length: HANDOFF_CHARACTERS / 1000 }, (_, at) => section(at));
    finalizeControl(store, projectRoot, {
      title: `Largest control ${index}`,
      changedFiles: [`control/largest-${index}.ts`],
      completedAt: new Date(CROWDED_WEEK - (index + 1) * DAY_MS).toISOString(),
      handoffPath: "HANDOFF.md",
      handoffContent: sections.join("\n\n"),
    });
  }
}

/**
 * A Session of three events and two pages that cite it, the first saved twice; and two Knowledge a Session contradicted.
 * @param {Store} store
 * @param {string} projectRoot
 */
function addPages(store, projectRoot) {
  const { id: sessionId } = finalizeControl(store, projectRoot, {
    title: "Paged control",
    events: [1, 2, 3].map((step) => ({ type: "execution", summary: `Step ${step}` })),
  });
  const save = (/** @type {"architecture" | "pitfalls"} */ slug, /** @type {number} */ version) => {
    if (version === 1) store.requestKnowledgePageUpdate({ projectRoot, slug });
    const saved = store.saveKnowledgePage({
      projectRoot,
      slug,
      idempotencyKey: `paged-control-${slug}-${version}`,
      sections: [
        { heading: "Synthetic", content: `Version ${version} of a control page.`, sourceSessionIds: [sessionId] },
      ],
    });
    if (saved.outcome !== "knowledge_page_saved")
      throw new Error(`Could not save the control page (${saved.outcome}).`);
    return saved.page.id;
  };
  // Two of one project, where every other one has a single contradicted Knowledge or more than a list previews.
  const contradicted = [1, 2].map((index) => recordControl(store, projectRoot, { title: `Paged control ${index}` }));
  finalizeControl(store, projectRoot, { title: "Contradicting control", contradictedKnowledgeIds: contradicted });
  save("architecture", 1);
  return { sessionId, pageId: save("architecture", 2), newPageId: save("pitfalls", 1) };
}

/**
 * Opens three of the answered requests for Knowledge candidates again: an answered one is given nothing to compare. A
 * project holds one open request at a time. Returns their ids.
 * @param {Store} store
 * @returns {string[]}
 */
function askAgainForCandidates({ databaseHandle: db }) {
  const ids = db
    .prepare(
      `SELECT id FROM knowledge_candidate_requests WHERE status = 'completed' AND project_id NOT IN
         (SELECT project_id FROM knowledge_candidate_requests WHERE status <> 'completed') ORDER BY rowid LIMIT 3`,
    )
    .all()
    .map(({ id }) => String(id));
  const reopen = db.prepare("UPDATE knowledge_candidate_requests SET status = 'processing' WHERE id = ?");
  for (const id of ids) reopen.run(id);
  return ids;
}

/**
 * A work summary that leaves pending items.
 * @param {string[]} nextSteps
 */
const leaving = (...nextSteps) => ({ outcomes: [], scope: [], decisions: [], verification: [], nextSteps });

/**
 * Finalizes one control Session, passed unless `input` says otherwise.
 * @param {Store} store
 * @param {string} projectRoot
 * @param {Partial<FinalizeSessionInput> & { title: string }} input
 */
function finalizeControl(store, projectRoot, input) {
  const result = store.finalizeSession({
    projectRoot,
    idempotencyKey: input.title,
    summary: "A Session of a control project.",
    workSummary: leaving(),
    verification: { status: "passed", summary: "synthetic" },
    ...input,
  });
  if (result.outcome !== "finalized") throw new Error(`Could not add the Session "${input.title}".`);
  return result.session;
}

/**
 * Records one control Knowledge and returns its id.
 * @param {Store} store
 * @param {string} projectRoot
 * @param {{ title: string, appliesTo?: string[] }} input
 * @returns {string}
 */
function recordControl(store, projectRoot, input) {
  const recorded = store.recordKnowledge(
    {
      projectRoot,
      idempotencyKey: input.title,
      kind: "pattern",
      body: "A Knowledge of a control project.",
      ...input,
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error(`Could not add the Knowledge "${input.title}".`);
  return recorded.knowledge.id;
}
