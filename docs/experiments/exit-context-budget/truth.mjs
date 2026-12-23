// The contract of the two context reads as pure predicates. They judge a view, which the reference model builds from its
// own answer and `answer-view.mjs` from the product's, against the stored facts; neither the model nor the product is
// imported here.
import { isCutOf } from "./json-text.mjs";

export const B = 24_000;
/** The JSON text of an id is listed when it is at most this wide (quotes included), as in the finalize receipt. */
export const ID_WIDTH = 66;
export const MAX_SESSIONS = 10;
export const SECTIONS = ["outcomes", "decisions", "nextSteps"];

export const idFits = (id) => JSON.stringify(id).length <= ID_WIDTH;
export const totalOf = (stored) => SECTIONS.reduce((sum, name) => sum + stored[name].length, 0);

/**
 * facts: { sources: [{ id, title, summary, outcomes, decisions, nextSteps, handoff }] }, the live source Sessions
 * view:  { size, quota (the model's only), listsSourceIds, sourceCount, unlisted, sessions: [{ id, title, summary, sections: { [name]: { total,
 *          items } }, handoff, truncated, size }] }
 * Each property answers undefined, or the first breach in words.
 */
export const PROPERTIES = {
  "answer at most B": (_facts, view) => (view.size > B ? `${view.size} characters` : undefined),

  "the quota is a finite number": (_facts, view) =>
    view.quota === undefined || Number.isFinite(view.quota) ? undefined : `s = ${view.quota}`,

  "the request counts its sources and lists no id": (facts, view) =>
    view.listsSourceIds
      ? "the request lists source ids"
      : view.sourceCount !== facts.sources.length
        ? `source count ${view.sourceCount}, stored ${facts.sources.length}`
        : undefined,

  "every source is listed or counted as unlisted": (facts, view) => {
    if (view.sessions.length > MAX_SESSIONS) return `lists ${view.sessions.length} Sessions`;
    const listed = new Set(view.sessions.map((session) => session.id));
    const wide = view.sessions.find((session) => !idFits(session.id));
    if (wide) return `lists an id ${JSON.stringify(wide.id).length} wide`;
    const expected = facts.sources.filter((source) => idFits(source.id)).slice(0, MAX_SESSIONS);
    const missing = expected.find((source) => !listed.has(source.id));
    if (missing) return `leaves out ${missing.id}, whose id fits`;
    const unlisted = facts.sources.length - view.sessions.length;
    return (view.unlisted ?? 0) === unlisted ? undefined : `${unlisted} left out, says ${view.unlisted ?? "nothing"}`;
  },

  "each section gives its total": (facts, view) =>
    eachSession(facts, view, (stored, shown) => {
      const wrong = SECTIONS.find((name) => shown.sections[name]?.total !== stored[name].length);
      return wrong && `${wrong} total ${shown.sections[wrong]?.total}, stored ${stored[wrong].length}`;
    }),

  "says whether a handoff text exists": (facts, view) =>
    eachSession(facts, view, (stored, shown) =>
      shown.handoff === stored.handoff ? undefined : `flag ${shown.handoff}, stored ${stored.handoff}`,
    ),

  "three empty sections give a summary preview": (facts, view) =>
    eachSession(facts, view, (stored, shown) =>
      totalOf(stored) > 0 || stored.summary === "" || shown.summary ? undefined : "no section item and no summary",
    ),

  "shown text is the stored text or a cut of it": (facts, view) =>
    eachSession(facts, view, (stored, shown) => {
      if (!isCutOf(shown.title, stored.title)) return "title";
      if (shown.summary !== undefined && !isCutOf(shown.summary, stored.summary)) return "summary";
      return SECTIONS.find((name) =>
        (shown.sections[name]?.items ?? []).some((item, index) => !isCutOf(item, stored[name][index] ?? "\u0000")),
      );
    }),

  "truncated exactly when something shown is cut or an item is missing": (facts, view) =>
    eachSession(facts, view, (stored, shown) => {
      const cut =
        shown.title !== stored.title ||
        (shown.summary !== undefined && shown.summary !== stored.summary) ||
        SECTIONS.some((name) => {
          const items = shown.sections[name]?.items ?? [];
          return items.length < stored[name].length || items.some((item, index) => item !== stored[name][index]);
        });
      return (shown.truncated === true) === cut ? undefined : `truncated ${shown.truncated}, cut ${cut}`;
    }),

  /** s is spent on content: a Session with content left out fills at least half of an equal share of the room. */
  "a cut Session uses its share": (facts, view) => {
    const sessionsSize = view.sessions.reduce((sum, session) => sum + session.size, 0);
    const share = Math.floor((B - (view.size - sessionsSize)) / Math.max(view.sessions.length, 1));
    return eachSession(facts, view, (stored, shown) => {
      const missing =
        SECTIONS.some((name) => (shown.sections[name]?.items ?? []).join("").length < stored[name].join("").length) ||
        (totalOf(stored) === 0 && (shown.summary ?? "").length < stored.summary.length);
      return missing && shown.size < share / 2 ? `${shown.size} characters of a share of ${share}` : undefined;
    });
  },
};

function eachSession(facts, view, judge) {
  const stored = new Map(facts.sources.map((source) => [source.id, source]));
  for (const shown of view.sessions) {
    const source = stored.get(shown.id);
    const breach = source ? judge(source, shown) : "a Session that is no source";
    if (breach) return `Session ${shown.id.slice(0, 40)}: ${breach}`;
  }
  return undefined;
}

/** Every breached property, by name. */
export function breachesOf(facts, view) {
  return Object.entries(PROPERTIES).flatMap(([name, judge]) => {
    const breach = judge(facts, view);
    return breach === undefined ? [] : [[name, breach]];
  });
}
