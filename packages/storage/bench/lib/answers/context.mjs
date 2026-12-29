/*
 * The context an Agent asks for before a task, and what one index of texts keeps for a recall: what each counts, from
 * the tables a person's writes fill, and the shapes it is asked in (lib/answer-shapes.mjs).
 */
import { JUDGED_WORD, RARE_WORD, WITHDRAWN_WORD, CROWDED_WORD } from "../answer-controls.mjs";
import { countOf, comparedItems, feedbackFacts, heldTexts, oncePerState, recallFacts } from "../answer-facts.mjs";
import { BROAD_CHANGE_FILES, anchorOf, knowledgeOf } from "./judgements.mjs";

/**
 * @typedef {import("node:sqlite").DatabaseSync} DatabaseSync
 * @typedef {import("../answer-facts.mjs").AnswerFacts} AnswerFacts
 * @typedef {import("../answer-shapes.mjs").Store} Store
 * @typedef {import("../answer-shapes.mjs").ScaleRefs} ScaleRefs
 * @typedef {import("../answer-shapes.mjs").AnswerControls} AnswerControls
 * @typedef {import("../answer-shapes.mjs").AnswerRead} AnswerRead
 * @typedef {import("../answer-shapes.mjs").AnswerShape} AnswerShape
 */

/** The Sessions a context lists as close to the task: their files say which rules apply. */
const CLOSE_SESSIONS = 5;

/**
 * The texts the index keeps one row each of: every part of a live Session and of a Knowledge that is not empty, and
 * each section of a raw text (in the synthetic data a section begins at a "# " heading,
 * and a text without one is a single section).
 * @param {DatabaseSync} db
 * @returns {number}
 */
const indexedTexts = (db) =>
  countOf(
    db,
    `SELECT COALESCE(SUM((title <> '') + (summary <> '') + (COALESCE(git_branch, '') <> '')
                + (SELECT COUNT(*) FROM json_each(s.work_summary_json) part
                    WHERE part.type = 'array' AND json_array_length(part.value) > 0)
                + (json_array_length(changed_files_json) > 0)
                + EXISTS (SELECT 1 FROM work_events e WHERE e.session_id = s.id)
                + (COALESCE(json_array_length(verification_json, '$.gaps'), 0) > 0)), 0)
           FROM sessions s WHERE voided_at IS NULL`,
  ) +
  countOf(
    db,
    `SELECT COALESCE(SUM((title <> '') + (body <> '') + (COALESCE(json_array_length(tags_json), 0) > 0)
                + (COALESCE(json_array_length(references_json), 0) > 0)), 0) FROM knowledge`,
  ) +
  countOf(
    db,
    `SELECT COALESCE(SUM(MAX(1, (length(r.content) - length(replace(r.content, '# ', ''))) / 2)), 0)
           FROM raw_snapshots r JOIN sessions s ON s.id = r.session_id WHERE s.voided_at IS NULL`,
  );

/**
 * The texts a word is weighed against: its share of them says how rare it is, which matters only beside another word.
 * @param {DatabaseSync} db
 * @param {string[]} words
 * @returns {AnswerFacts}
 */
const indexFacts = (db, words) => ({
  weighedTexts: words.length > 1 ? oncePerState(db, "indexed texts", () => indexedTexts(db)) : 0,
});

/**
 * The rules and the stored paths the files of the closest Sessions lead to.
 * @param {DatabaseSync} db
 * @param {string} projectId
 * @param {string[]} sessionIds
 * @returns {AnswerFacts}
 */
function closeFileFacts(db, projectId, sessionIds) {
  const pathsOf = (/** @type {string} */ where, /** @type {string} */ parameter) =>
    db
      .prepare(
        `SELECT DISTINCT lower(file.value) AS path FROM sessions s, json_each(s.changed_files_json) file WHERE ${where}`,
      )
      .all(parameter)
      .map(({ path }) => String(path));
  const files = pathsOf(
    `s.id IN (SELECT value FROM json_each(?)) AND json_array_length(s.changed_files_json) <= ${BROAD_CHANGE_FILES}`,
    JSON.stringify(sessionIds),
  );
  const parts = new Set(files.flatMap((file) => file.split("/")));
  const nameOf = (/** @type {string} */ path) => path.split("/").at(-1) ?? "";
  const names = new Set(files.map(nameOf));
  const rules = knowledgeOf(db, "project_id = ?", projectId).filter(({ appliesTo }) =>
    appliesTo.some((pattern) => parts.has(anchorOf(pattern))),
  );
  const paths = names.size > 0 ? pathsOf("s.project_id = ? AND s.voided_at IS NULL", projectId) : [];
  return {
    closeRules: rules.length,
    closeParts: parts.size,
    closeNames: names.size,
    sameNamePaths: paths.filter((path) => names.has(nameOf(path))).length,
  };
}

/**
 * What the context of a task counts: the texts that hold its words (every project's are matched, one project's are
 * ranked), what the closest Sessions' files lead to, and the project's own lists.
 * @param {Store} store
 * @param {{ id: string, root: string }} project
 * @param {string[]} words
 * @returns {AnswerFacts}
 */
function taskContextFacts(store, project, words) {
  const db = store.databaseHandle;
  // A voided Session has left the index; an archived Knowledge has not, and is left out when its text is ranked.
  const texts = heldTexts(db, words).filter(({ kind, live }) => live || kind === "knowledge");
  const own = texts.filter((text) => text.live && text.tracked && text.project === project.id);
  const recalled = store.recall({
    q: words.join(" "),
    projectRoot: project.root,
    types: ["session"],
    limit: CLOSE_SESSIONS,
  });
  if (!("hits" in recalled)) throw new Error("The task's words did not recall anything to compare with.");
  // One word is matched by the ranking itself; several are listed one by one, once the project has a text to rank.
  const listed = words.length > 1 && own.length > 0;
  const pending = `FROM outstanding_items i JOIN sessions s ON s.id = i.source_session_id
    WHERE i.project_id = ? AND i.status = 'pending' AND s.voided_at IS NULL`;
  const knowledgeTexts = own.filter(({ kind }) => kind === "knowledge");
  const ranked = [...new Set(knowledgeTexts.map(({ id }) => id))];
  return {
    sessionTexts: own.length - knowledgeTexts.length,
    knowledgeTexts: knowledgeTexts.length,
    rankedKnowledge: ranked.length,
    ...feedbackFacts(db, ranked),
    otherTexts: texts.length - own.length,
    listedWords: listed ? words.length : 0,
    listedMatches: listed ? texts.reduce((sum, { held }) => sum + held, 0) : 0,
    ...indexFacts(db, words),
    ...closeFileFacts(
      db,
      project.id,
      recalled.hits.map(({ id }) => id),
    ),
    pendingItems: countOf(db, `SELECT COUNT(*) ${pending}`, project.id),
    comparedItems: comparedItems(db, project.id),
    pendingSources: countOf(db, `SELECT COUNT(DISTINCT i.source_session_id) ${pending}`, project.id),
    knowledge: countOf(db, "SELECT COUNT(*) FROM knowledge WHERE project_id = ? AND status = 'active'", project.id),
    pages: countOf(db, "SELECT COUNT(*) FROM knowledge_pages WHERE project_id = ?", project.id),
    decisions: countOf(
      db,
      `SELECT COUNT(*) FROM session_decisions d JOIN sessions s ON s.id = d.session_id
        WHERE d.project_id = ? AND d.origin = 'agent_autonomous' AND d.review_status = 'pending'
          AND d.retired_at IS NULL AND s.voided_at IS NULL`,
      project.id,
    ),
  };
}

/**
 * @param {Store} store
 * @param {{ id: string, root: string }} project
 * @param {string} task
 * @returns {AnswerRead}
 */
const taskContext = (store, project, task) => ({
  read: () => store.getContext(project.root, { task }),
  facts: () => taskContextFacts(store, project, task.split(" ")),
  answered: ({ pendingOutstandingItemsTotal }) => ({ pendingItems: pendingOutstandingItemsTotal }),
});

/**
 * A recall over every project. What it lists and what it says it left out are the documents it ranked.
 * @param {Store} store
 * @param {string} q
 * @returns {AnswerRead}
 */
export const recall = (store, q) => ({
  read: () => store.recall({ q, limit: 8 }),
  facts: () => ({
    ...recallFacts(store.databaseHandle, { words: q.split(" ") }),
    ...indexFacts(store.databaseHandle, q.split(" ")),
  }),
  answered: ({ hits, omitted = [] }) => ({
    knowledge:
      hits.filter((/** @type {{ type: string }} */ hit) => hit.type === "knowledge").length +
      (omitted.find((/** @type {{ section: string }} */ { section }) => section === "knowledge")?.count ?? 0),
  }),
});

/**
 * The reads whose words the whole index weighs, for the shapes that change how many texts it keeps.
 * @param {Store} store
 * @param {ScaleRefs} refs
 * @returns {Record<string, AnswerRead>}
 */
export function indexReads(store, refs) {
  return {
    "getContext (task)": taskContext(store, refs.projects[0], "billing sync"),
    recall: recall(store, "graph renderer"),
  };
}

/**
 * The context of other tasks and of other projects.
 * @param {Store} store
 * @param {ScaleRefs} refs
 * @param {AnswerControls} controls
 * @returns {Record<string, AnswerShape[]>}
 */
export function contextShapes(store, refs, controls) {
  const { projects } = refs;
  /** @type {Array<[shape: string, project: { id: string, root: string }, task: string]>} */
  const asked = [
    ["another project", projects[1], "billing sync"],
    ["other words", projects[2], "graph renderer"],
    ["words of contradicted Knowledge", projects[3], "report pipeline"],
    ["words few reports are about", projects[5], "queue worker"],
    ["a small project", projects[8], "search ranking"],
    ["a report of a voided Session", projects[projects.length - 1], "search ranking"],
    ["three words", projects[0], "graph billing rule"],
    ["one word", projects[0], "billing"],
    ["one word of another project", projects[1], "export"],
    ["Knowledge only", projects[1], "rule"],
    ["judged records", controls.judged, JUDGED_WORD],
    ["two judged Knowledge", controls.judged, `${JUDGED_WORD} ${WITHDRAWN_WORD}`],
    ["a rare word", controls.few, RARE_WORD],
    ["words of other projects", controls.few, "billing sync"],
    ["a crowded week", controls.crowded, CROWDED_WORD],
    ["no Session", controls.empty, "billing sync"],
  ];
  return {
    "getContext (task)": asked.map(([shape, project, task]) => ({ shape, ...taskContext(store, project, task) })),
  };
}
