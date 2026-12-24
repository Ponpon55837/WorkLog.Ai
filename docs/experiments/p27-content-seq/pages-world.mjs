// What B's two runners share: the copies, the steps of a page's Agent, and a truth that never reads a revision: the text
// of each cited Session as the read a page was saved from showed it, beside its text now.
import { load } from "./copy.mjs";
import { Machine, must, SLUG, tick } from "./machine.mjs";

/** 丙 leaves the pages as they are, 乙 compares with the shared counter, 甲 keeps a read point of its own. */
export const PRODUCTS = {
  現況: await load("base"),
  丙: await load("column"),
  乙: await load("pages-shared"),
  甲: await load("pages-own"),
};
export const WRONG_IMPORT = await load("wrong-pages-import");
export const FILE = "src/hive/frame.ts";

let writes = 0;

const CONTENT = `json_array(title, summary, work_summary_json, completed_at, started_at, commit_sha, git_branch, changed_files_json,
  changed_files_confirmed, changed_file_changes_json, verification_json, iif(voided_at IS NULL, 'live', 'voided'))`;
/** What each Session says, by id. */
export const contents = (machine) =>
  new Map(
    machine.db
      .prepare(`SELECT id, ${CONTENT} AS text FROM sessions`)
      .all()
      .map(({ id, text }) => [id, text]),
  );

const PROGRESS = `covered_through_completed_at, covered_through_session_id, checked_through_session_id, reviewed_through_revision`;

/** What the Agent is shown: the cited Sessions said to have changed, and the others it lists. */
function shown(context) {
  const changed = (context.page.reviewSections ?? [])
    .flatMap(({ sources }) => sources)
    .filter(({ reasons }) => reasons.includes("source_updated_after_save"))
    .map(({ sourceSessionId }) => sourceSessionId);
  const cited = new Set((context.page.sections ?? []).flatMap(({ sourceSessionIds }) => sourceSessionIds));
  const listed = (context.sessions ?? []).map(({ id }) => id).filter((id) => !cited.has(id));
  return { changed: [...new Set(changed)].sort(), waiting: listed, cited: [...cited] };
}

export function readPage(machine) {
  tick();
  return { ...shown(machine.readPage()), stored: storedProgress(machine) };
}
export const storedProgress = (machine) => machine.db.prepare(`SELECT ${PROGRESS} FROM knowledge_pages`).get();

/** The Agent reads the page and saves it with these sources: what the read listed is passed. */
export function review(machine, sources, content = "Fictional rule.") {
  tick();
  const context = machine.readPage();
  const known = contents(machine);
  tick();
  const saved = machine.store.saveKnowledgePage({
    projectRoot: machine.root,
    slug: SLUG,
    idempotencyKey: `review-${(writes += 1)}`,
    reviewToken: context.reviewToken,
    sections: [{ heading: "Hive", content, sourceSessionIds: sources }],
  });
  return { ...shown(context), known, outcome: saved.outcome };
}

/** Reads and saves until nothing is listed any more: every other Session the Agent was shown. */
export function drain(machine, sources) {
  const seen = new Set();
  for (let round = 0; round < 12; round += 1) {
    const { waiting } = review(machine, sources, `Fictional rule ${round}.`);
    if (waiting.length === 0) return seen;
    for (const id of waiting) seen.add(id);
  }
  throw new Error("The list never ends.");
}

export const start = (product) => new Machine({ storage: product }).addProject();

export function summary(machine, sessionId, text) {
  tick();
  const key = { sessionId, idempotencyKey: `summary-${(writes += 1)}` };
  must(machine.store.updateSessionSummary({ ...key, summary: text, mode: "replace" }), "summary_updated");
}

export function setVoid(machine, sessionId, voided) {
  tick();
  const input = { sessionId, voided, ...(voided ? { reason: "Fictional." } : {}) };
  must(machine.store.setSessionVoid(input), "session_void_updated");
}
