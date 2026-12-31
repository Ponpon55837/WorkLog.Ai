/**
 * The cursor of a keyset list holds the list's name and version, two hashes and the key of the last row. A key value is
 * one of two fixed-width kinds, so a cursor's length is a function of its list, never of the data:
 * - `integer`: a safe integer (`walk_seq`, `sequence`, a version or revision);
 * - `timestamp`: a canonical instant `YYYY-MM-DDTHH:mm:ss.sssZ` (24 ASCII characters).
 * No ID or other free text is ever part of a key.
 */
export type CursorValueKind = "timestamp" | "integer";

/** What a cursor of one list carries: the codec checks a cursor against it and its length bound is computed from it. */
export interface KeysetCursorShape {
  readonly name: string;
  readonly version: number;
  readonly kinds: readonly CursorValueKind[];
}

/** The cursor of every keyset list. Storage builds each list's spec on its entry; a test checks they agree. */
export const KEYSET_CURSOR_SHAPES = {
  sessionLinks: { name: "session.links", version: 2, kinds: ["integer"] },
  threadsList: { name: "threads.list", version: 1, kinds: ["timestamp", "integer"] },
  threadOwed: { name: "threads.owed", version: 1, kinds: ["timestamp", "integer", "integer"] },
  threadSegment: { name: "threads.segment", version: 1, kinds: ["timestamp", "integer"] },
  sessionsWalk: { name: "sessions.walk", version: 2, kinds: ["integer"] },
  knowledgeWalk: { name: "knowledge.walk", version: 2, kinds: ["integer"] },
  outstandingIds: { name: "outstanding.ids", version: 2, kinds: ["integer"] },
  reportRequestSources: { name: "report.requestSources", version: 1, kinds: ["integer"] },
  sessionsList: { name: "sessions.list", version: 2, kinds: ["timestamp", "integer"] },
  decisionsByCompleted: { name: "decisions.byCompleted", version: 1, kinds: ["timestamp", "integer", "integer"] },
  decisionsByReviewed: { name: "decisions.byReviewed", version: 1, kinds: ["timestamp", "integer", "integer"] },
  knowledgeList: { name: "knowledge.list", version: 2, kinds: ["timestamp", "integer"] },
  cleanupRequests: { name: "outstandingCleanup.requests", version: 1, kinds: ["timestamp", "integer"] },
  reportSummaries: { name: "report.summaries", version: 1, kinds: ["timestamp", "integer"] },
  synthesisRequests: { name: "reportSynthesis.requests", version: 1, kinds: ["timestamp", "integer"] },
  backfillRequests: { name: "metadataBackfill.requests", version: 1, kinds: ["timestamp", "integer"] },
  backfillPreview: { name: "metadataBackfill.preview", version: 1, kinds: ["timestamp", "integer"] },
  backfillContext: { name: "metadataBackfill.context", version: 1, kinds: ["integer"] },
  candidatesByCreated: { name: "knowledgeCandidates.byCreated", version: 2, kinds: ["timestamp", "integer"] },
  candidatesByDecided: { name: "knowledgeCandidates.byDecided", version: 2, kinds: ["timestamp", "integer"] },
  reviewedKnowledge: { name: "agentReview.reviewedKnowledge", version: 2, kinds: ["timestamp", "integer"] },
  reviewContext: { name: "agentReview.context", version: 1, kinds: ["integer"] },
  cleanupContextItems: { name: "outstandingCleanup.contextItems", version: 1, kinds: ["integer"] },
  cleanupLaterSessions: { name: "outstandingCleanup.laterSessions", version: 1, kinds: ["timestamp", "integer"] },
  auditHistory: { name: "knowledge.auditHistory", version: 3, kinds: ["timestamp", "integer", "integer"] },
  feedbackHistory: { name: "knowledge.feedbackHistory", version: 3, kinds: ["timestamp", "integer"] },
  /** The key of `sessions.list`, then the data revision of the first page. */
  reportLists: { name: "report.lists", version: 1, kinds: ["timestamp", "integer", "integer"] },
  pagesList: { name: "pages.list", version: 1, kinds: ["integer", "integer"] },
  pageVersions: { name: "page.versions", version: 3, kinds: ["integer", "integer"] },
  presentationHistory: { name: "report.presentationHistory", version: 1, kinds: ["integer"] },
  timeline: { name: "timeline.stream", version: 3, kinds: ["timestamp", "integer", "integer", "integer"] },
  fileHistory: { name: "fileHistory.sessions", version: 2, kinds: ["timestamp", "integer"] },
  hotspotSessions: { name: "hotspot.sessions", version: 1, kinds: ["integer", "integer"] },
  /**
   * The key of `attention-streams.ts`, then the data revision of the walk, what it leaves out as it could not be read (a
   * bit per kind, in the order of `ATTENTION_KINDS`) and the instant its snoozes are compared with.
   */
  attention: {
    name: "attention.waiting",
    version: 2,
    kinds: ["integer", "timestamp", "integer", "integer", "integer", "integer", "integer", "timestamp"],
  },
  attentionPutAway: { name: "attention.putAway", version: 1, kinds: ["timestamp", "integer", "integer", "timestamp"] },
  graph: {
    name: "graph.walk",
    version: 4,
    kinds: ["integer", "integer", "timestamp", "integer", "integer", "timestamp", "integer"],
  },
} as const satisfies Record<string, KeysetCursorShape>;

export const CURSOR_FORMAT = 1;
/** Hex characters of the database hash and of the filter hash a cursor carries. */
export const CURSOR_DATABASE_HASH_LENGTH = 8;
export const CURSOR_FILTER_HASH_LENGTH = 16;

/** The widest value of each kind, as JSON: the longest safe integer and a canonical instant. */
const WIDEST_VALUE: Record<CursorValueKind, string | number> = {
  integer: Number.MIN_SAFE_INTEGER,
  timestamp: "0000-00-00T00:00:00.000Z",
};

/**
 * The cursor payload before encoding: `[format, name, version, databaseHash, filterHash, ...key]`. The encoder and the
 * length bound share it, so the bound is the length of the widest payload the encoder can write.
 */
export function cursorPayload(
  shape: Pick<KeysetCursorShape, "name" | "version">,
  databaseHash: string,
  filterHash: string,
  values: readonly (string | number)[],
): string {
  return JSON.stringify([CURSOR_FORMAT, shape.name, shape.version, databaseHash, filterHash, ...values]);
}

/** Base64url without padding: 4 characters for every 3 bytes, rounded up. */
function base64UrlLength(bytes: number): number {
  return Math.ceil((bytes * 4) / 3);
}

/** The longest cursor of a list: its widest payload, encoded. */
export function cursorLength(shape: KeysetCursorShape): number {
  const payload = cursorPayload(
    shape,
    "0".repeat(CURSOR_DATABASE_HASH_LENGTH),
    "0".repeat(CURSOR_FILTER_HASH_LENGTH),
    shape.kinds.map((kind) => WIDEST_VALUE[kind]),
  );
  return base64UrlLength(new TextEncoder().encode(payload).length);
}

/** The longest cursor of any list: the input bound of every cursor field. */
export const CURSOR_MAX_LENGTH = Math.max(...Object.values(KEYSET_CURSOR_SHAPES).map((shape) => cursorLength(shape)));
