// A reference builder of the candidate context, to show that the contract can be met and what it costs. `defect` names
// one way to get it wrong (run-mutants.mjs); `allocation` is "equal" (s for everyone) or "maxmin" (the room short
// Sessions leave goes to the long ones). Time O(text shown + n log n).
import { cutToUnits, cutToWidth, widthOf } from "./json-text.mjs";
import { emptyFrame, emptySession, frameLength } from "./quota.mjs";
import { B, idFits, MAX_SESSIONS, SECTIONS, totalOf } from "./truth.mjs";

export const TITLE_UNITS = 120;
const lengthOf = (value) => JSON.stringify(value).length;

/** source -> its Session of at most `quota` characters, separator included. */
function fillSession(source, quota, defect) {
  const title = defect === "title cut by units splits a pair" ? splitCut(source.title) : cutToUnits(source.title, TITLE_UNITS);
  const empty = totalOf(source) === 0;
  const givesSummary = defect === "summary only without workSummary" ? !source.hasWorkSummary : empty;
  const session = emptySession({
    id: source.id,
    title: title.text,
    counts: SECTIONS.map((name) => source[name].length),
    handoff: source.handoff,
    summary: givesSummary,
    // `false` is reserved, and a cut writes `true`: the character this saves per Session would hide a missing comma.
    truncated: defect === "separators not counted",
  });
  let room = quota - 1 - lengthOf(session);
  let cut = title.cut && defect !== "title cut not marked";
  const measure = defect === "text measured in units" ? (text) => text.length : widthOf;
  /** The text, or the part of it the room holds; undefined when not even one character fits. The first cut ends the room. */
  const take = (text, overhead) => {
    if (room < overhead + Math.min(measure(text), 1)) {
      room = 0;
      return undefined;
    }
    const taken =
      defect === "text measured in units" ? cutToUnits(text, room - overhead) : cutToWidth(text, room - overhead);
    room = taken.cut ? 0 : room - overhead - measure(taken.text);
    cut ||= taken.cut;
    return taken.text;
  };
  if (givesSummary) {
    const summary = take(source.summary, 0);
    if (summary === undefined) cut = true;
    else session.summary = summary;
  }
  for (const name of SECTIONS)
    for (const text of source[name]) {
      const { items } = session[name];
      const item = take(text, items.length > 0 ? 3 : 2);
      if (item === undefined) {
        cut = true;
        break;
      }
      items.push(item);
    }
  session.truncated = cut;
  return session;
}
const splitCut = (title) =>
  title.length <= TITLE_UNITS ? { text: title, cut: false } : { text: title.slice(0, TITLE_UNITS), cut: true };

/** What a Session takes when nothing but its title is cut: an upper bound of its use, separator included. */
function demandOf(source) {
  const text = (value) => widthOf(value) + 2;
  const session = emptySession({
    id: source.id,
    title: cutToUnits(source.title, TITLE_UNITS).text,
    counts: SECTIONS.map((name) => source[name].length),
    handoff: source.handoff,
    summary: totalOf(source) === 0,
  });
  const items = SECTIONS.reduce(
    (sum, name) => sum + source[name].reduce((inner, item) => inner + text(item) + 1, 0) - (source[name].length ? 1 : 0),
    0,
  );
  return lengthOf(session) + 1 + items + (totalOf(source) === 0 ? widthOf(source.summary) : 0);
}

/** Max-min fair shares of `room`: smallest demand first, each takes min(demand, equal part of what is left). */
export function waterFill(room, demands) {
  const shares = new Array(demands.length);
  const order = demands.map((_, index) => index).sort((a, b) => demands[a] - demands[b]);
  order.forEach((index, taken) => {
    shares[index] = Math.min(demands[index], Math.floor(room / (order.length - taken)));
    room -= shares[index];
  });
  return shares;
}

/** world: { request: { id, projectId, projectName }, sources, knowledge, server } -> { answer, quota } */
export function buildContext({ request, sources, knowledge, server }, { allocation = "equal", defect } = {}) {
  const listed = sources.filter((source) => idFits(source.id)).slice(0, MAX_SESSIONS);
  const unlisted = {
    "wide id dropped uncounted": 0,
    "sources past the tenth uncounted": sources.filter((source) => !idFits(source.id)).length,
  }[defect];
  const answer = emptyFrame({
    requestId: request.id,
    projectId: request.projectId,
    projectName: cutToUnits(request.projectName, TITLE_UNITS).text,
    count: sources.length,
    candidateCount: 0,
    unlisted: unlisted ?? sources.length - listed.length,
    omitted: 0,
  });
  const n = listed.length;
  const spent =
    frameLength(answer) +
    (defect === "server not counted" ? 0 : lengthOf(server)) +
    (defect === "K not counted" ? 0 : lengthOf(knowledge));
  const room = B - spent;
  let quota = Math.floor(room / Math.max(n, 1));
  if (defect === "constant quota") quota = Math.floor(B / MAX_SESSIONS);
  if (defect === "divides by n = 0") quota = Math.floor(room / n);
  const shares = allocation === "maxmin" ? waterFill(room, listed.map(demandOf)) : listed.map(() => quota);
  // The naive count gives each Session its whole share and forgets the comma after it.
  const separator = defect === "separators not counted" ? 1 : 0;
  answer.sessions = listed.map((source, index) => fillSession(source, shares[index] + separator, defect));
  answer.existingKnowledge = knowledge;
  answer.server = server;
  return { answer, quota };
}

/** The model's answer as a view for truth.mjs. */
export function viewOf({ answer, quota }) {
  return {
    size: lengthOf(answer),
    quota,
    listsSourceIds: "sourceSessionIds" in answer.request,
    sourceCount: answer.request.sourceSessionCount,
    unlisted: answer.sessionsNotListed,
    sessions: answer.sessions.map((session) => ({
      id: session.id,
      title: session.title,
      summary: session.summary,
      sections: Object.fromEntries(SECTIONS.map((name) => [name, session[name]])),
      handoff: session.hasHandoff,
      truncated: session.truncated,
      size: lengthOf(session),
    })),
  };
}
