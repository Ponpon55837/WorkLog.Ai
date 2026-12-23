// The arithmetic of the candidate context: the widest frame, the widest fixed part of a Session, and the quota
//
//   s = floor((B - F - S - K) / max(n, 1))        F frame, S server value, K existing knowledge value, n listed Sessions
//
// with every separator counted: each Session weighs |json| + 1 and F is taken with an empty list, less 1.
// Condition for every answer to fit without cutting an envelope:  f + 1 <= s,  f the widest Session with no content.
import { B, MAX_SESSIONS, SECTIONS } from "./truth.mjs";

const INSTANT = "2026-01-01T00:00:00.000Z";
/** Array entries in one imported JSON column of 2,000,000 characters: `[""` and `,""` each take 3, so 6 digits. */
export const WIDEST_ITEM_COUNT = 666_666;
/** The largest finite count a file may carry (`Number.isInteger`), as JSON writes it: 23 characters. */
export const WIDEST_IMPORTED_NUMBER = Number.MAX_VALUE;

/** The Session object with every text empty. `titleText` is what stands between the title's quotes. */
export function emptySession({ id, title = "", counts = [0, 0, 0], handoff = false, truncated = false, summary = false }) {
  return {
    id,
    title,
    completedAt: INSTANT,
    ...Object.fromEntries(SECTIONS.map((name, index) => [name, { total: counts[index], items: [] }])),
    ...(summary ? { summary: "" } : {}),
    hasHandoff: handoff,
    truncated,
  };
}

/** The answer without Sessions, server and knowledge values (both `null`, 4 characters each, taken off again). */
export function emptyFrame({ requestId, projectId, projectName, count, candidateCount, unlisted, omitted }) {
  return {
    outcome: "knowledge_candidate_context",
    request: {
      id: requestId,
      projectId,
      projectName,
      status: "processing",
      requestedAt: INSTANT,
      startedAt: INSTANT,
      sourceSessionCount: count,
      candidateCount,
    },
    sessions: [],
    ...(unlisted ? { sessionsNotListed: unlisted } : {}),
    omittedWorkSummarySections: ["scope", "verification"],
    sessionReadWith: "work_get_session",
    existingKnowledge: null,
    ...(omitted ? { existingKnowledgeOmitted: omitted } : {}),
    server: null,
  };
}
const NULLS = 2 * 4;
/** F of a frame: its length without the two values, less the separator the first Session does not take. */
export const frameLength = (frame) => JSON.stringify(frame).length - NULLS - 1;

/** s; `undefined` for n = 0 would do as well, but a quota is always a number here. */
export const quotaOf = ({ frame, server, knowledge, n }) => Math.floor((B - frame - server - knowledge) / Math.max(n, 1));

/** The largest K for which every listed Session keeps `content` characters beside its fixed part. */
export const knowledgeCap = ({ frame, server, fixed, content = 0, n = MAX_SESSIONS }) =>
  B - frame - server - n * (fixed + 1 + content);
