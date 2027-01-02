import {
  KNOWLEDGE_PAGE_CURSOR_REFUSAL_CODES,
  KNOWLEDGE_PAGE_MAX_SECTIONS,
  KNOWLEDGE_PAGE_SECTION_SOURCE_LIMIT,
  KNOWLEDGE_PAGE_TOKEN_REFUSAL_CODES,
  KNOWLEDGE_PAGE_WARNING_CODES,
  type KnowledgePageLimits,
  type KnowledgePageRecord,
  type KnowledgePageLimit,
  type KnowledgePageSectionChanges,
  type KnowledgePageStatus,
  type KnowledgePageText,
} from "@work-intelligence/core";
import type { AgentStore } from "@work-intelligence/storage";
import { ID_RULE } from "./agent-form.js";
import {
  KEY_CONFLICT,
  REDACTIONS,
  SERVER,
  SKIPPED,
  VALUE_UNREADABLE,
  answerBounds,
  keyConflictReceipt,
  putRedactions,
  putServer,
  skippedReceipt,
  valueUnreadableReceipt,
  storedInstant,
  type ReceiptSurroundings,
} from "./receipt-blocks.js";
import {
  BOOL,
  COUNT,
  ID,
  INSTANT,
  Receipt,
  TRUE,
  count,
  groupBy,
  groupsOf,
  oneOf,
  subsetOf,
  within,
  type Leaf,
  type Shape,
  everyCode,
} from "./receipt-shape.js";
import { notesLeaf, putNotes } from "./write-notes.js";

// The receipts of the Knowledge page writes. The request holds the sections, headings and source ids, so a receipt names
// each by its position there; the stored page is read with work_get_knowledge_page_context.

type RequestResult = ReturnType<AgentStore["requestKnowledgePageUpdate"]>;
type SaveResult = ReturnType<AgentStore["saveKnowledgePage"]>;
type SavedResult = Extract<SaveResult, { outcome: "knowledge_page_saved" }>;
type CheckedResult = ReturnType<AgentStore["markKnowledgePageChecked"]>;

interface SentSection {
  heading: string;
  sourceSessionIds: readonly string[];
}
/** The parts of a save a receipt points into, as they were sent. */
interface SaveRequest {
  sections?: readonly SentSection[];
  upsertSections?: readonly SentSection[];
  removeHeadings?: readonly string[];
  reviewToken?: string;
}

/** The most source ids one sent section may cite; a test holds it to the input schema. */
const MAX_SENT_SOURCES = 200;
const SECTION_POSITION: Leaf = { width: String(KNOWLEDGE_PAGE_MAX_SECTIONS - 1).length };
const SOURCE_POSITION: Leaf = { width: String(MAX_SENT_SOURCES - 1).length };
/** A sent section's position, to positions in its `sourceSessionIds`. */
const SENT_SOURCES = groupsOf(
  Array.from({ length: KNOWLEDGE_PAGE_MAX_SECTIONS }, (_, section) => String(section)),
  SOURCE_POSITION,
  KNOWLEDGE_PAGE_MAX_SECTIONS * MAX_SENT_SOURCES,
);
const SECTION_CHANGE_KINDS = everyCode<keyof KnowledgePageSectionChanges>({
  replaced: true,
  added: true,
  removed: true,
  unchanged: true,
});
/** `replaced`, `added` and `unchanged` are positions in `upsertSections`, `removed` in `removeHeadings`. */
const SECTION_CHANGES = groupsOf(SECTION_CHANGE_KINDS, SECTION_POSITION, 2 * KNOWLEDGE_PAGE_MAX_SECTIONS);
/** The list of the request, to positions in it. */
const SENT_HEADINGS = groupsOf(
  ["sections", "upsertSections", "removeHeadings"],
  SECTION_POSITION,
  2 * KNOWLEDGE_PAGE_MAX_SECTIONS,
);

/** A save gives no token: a further write or mark starts from another read. */
const READ_AGAIN = oneOf("work_get_knowledge_page_context");

/** The longest slug the input takes: 40 characters of `a-z0-9-`. */
const SLUG: Leaf = { width: 42 };
const PAGE = {
  unreadable: subsetOf("sections", "reviewBasis"),
  slug: SLUG,
  version: COUNT,
  status: oneOf(...everyCode<KnowledgePageStatus>({ empty: true, fresh: true, has_new_data: true })),
  newSessionCount: COUNT,
  needsReview: TRUE,
  updateRequestsWaiting: COUNT,
} as const satisfies Shape;

const SIZE = {
  sectionCount: COUNT,
  maxSections: COUNT,
  contentChars: COUNT,
  maxContentChars: COUNT,
} as const satisfies Shape;
/** `near`: the limits the page is close to; `headings`: how many of its largest sections could move. */
const SPLIT = {
  near: subsetOf(...everyCode<KnowledgePageLimit>({ sections: true, content: true })),
  headings: COUNT,
} as const satisfies Shape;

const WARNINGS = subsetOf(...KNOWLEDGE_PAGE_WARNING_CODES);

/** No page has the slug of the request: `next` is the operation that creates it. */
const PAGE_NOT_FOUND = {
  outcome: oneOf("not_found"),
  next: oneOf("work_request_knowledge_page_update"),
  server: SERVER,
} as const satisfies Shape;
const INVALID_TOKEN = {
  outcome: oneOf("invalid_review_token"),
  code: oneOf(...KNOWLEDGE_PAGE_TOKEN_REFUSAL_CODES),
  server: SERVER,
} as const satisfies Shape;
const INVALID_CURSOR = {
  outcome: oneOf("invalid_cursor"),
  code: oneOf(...KNOWLEDGE_PAGE_CURSOR_REFUSAL_CODES),
  server: SERVER,
} as const satisfies Shape;

const REQUEST_SHAPES = {
  knowledge_page_update_requested: {
    outcome: oneOf("knowledge_page_update_requested"),
    page: PAGE,
    notChanged: subsetOf(...everyCode<KnowledgePageText>({ title: true, question: true })),
    notes: notesLeaf(["page_text_stays"]),
    redactions: REDACTIONS,
    server: SERVER,
  },
  invalid_page: { outcome: oneOf("invalid_page"), code: oneOf("needs_title_and_question"), server: SERVER },
  skipped: SKIPPED,
} as const satisfies Record<RequestResult["outcome"], Shape>;

const SAVE_SHAPES = {
  knowledge_page_saved: {
    outcome: oneOf("knowledge_page_saved"),
    duplicate: BOOL,
    unreadable: subsetOf("previousSections"),
    page: PAGE,
    sectionChanges: SECTION_CHANGES,
    next: READ_AGAIN,
    notes: notesLeaf(["earlier_version_text"]),
    warnings: WARNINGS,
    unreadHistory: COUNT,
    droppedSources: SENT_SOURCES,
    redactions: REDACTIONS,
    size: SIZE,
    splitSuggestion: SPLIT,
    server: SERVER,
  },
  not_found: PAGE_NOT_FOUND,
  invalid_sources: {
    outcome: oneOf("invalid_sources"),
    sources: SENT_SOURCES,
    idRule: oneOf(ID_RULE),
    server: SERVER,
  },
  invalid_review_token: INVALID_TOKEN,
  invalid_cursor: INVALID_CURSOR,
  idempotency_conflict: KEY_CONFLICT,
  section_not_found: { outcome: oneOf("section_not_found"), missing: SENT_HEADINGS, server: SERVER },
  page_limit_exceeded: {
    outcome: oneOf("page_limit_exceeded"),
    code: oneOf("no_sections", "too_many_sections", "too_much_content"),
    ...SIZE,
    splitSuggestion: SPLIT,
    server: SERVER,
  },
  version_conflict: {
    outcome: oneOf("version_conflict"),
    baseVersion: COUNT,
    currentVersion: COUNT,
    next: READ_AGAIN,
    changed: SENT_HEADINGS,
    changedElsewhere: COUNT,
    server: SERVER,
  },
  stored_value_unreadable: VALUE_UNREADABLE,
  skipped: SKIPPED,
} as const satisfies Record<SaveResult["outcome"], Shape>;

const CHECKED_SHAPES = {
  knowledge_page_checked: {
    outcome: oneOf("knowledge_page_checked"),
    page: {
      ...PAGE,
      checkedThrough: { sessionId: ID, sessionIdOmitted: oneOf("too_wide"), completedAt: INSTANT },
      sourcedThrough: INSTANT,
    },
    warnings: WARNINGS,
    server: SERVER,
  },
  not_found: PAGE_NOT_FOUND,
  invalid_review_token: INVALID_TOKEN,
  invalid_cursor: INVALID_CURSOR,
  stored_value_unreadable: VALUE_UNREADABLE,
  skipped: SKIPPED,
} as const satisfies Record<CheckedResult["outcome"], Shape>;

/** A heading as the store matches it. */
const headingKey = (heading: string): string => heading.trim().toLowerCase();

/** For each list of headings the request sent, the positions of those in `keys`. O(headings sent). */
function sentHeadings(input: SaveRequest, keys: ReadonlySet<string>) {
  const lists = {
    sections: input.sections?.map((section) => section.heading),
    upsertSections: input.upsertSections?.map((section) => section.heading),
    removeHeadings: input.removeHeadings,
  };
  return Object.entries(lists).flatMap(([list, headings]) =>
    (headings ?? []).flatMap((heading, position) =>
      keys.has(headingKey(heading)) ? [{ list, position, key: headingKey(heading) }] : [],
    ),
  );
}

const headingPositions = (sent: ReturnType<typeof sentHeadings>) =>
  groupBy(
    SENT_HEADINGS,
    sent.map(({ list, position }) => [list, position] as const),
  );

function sectionChangesOf(input: SaveRequest, changes: NonNullable<SavedResult["sectionChanges"]>) {
  const changeOf = new Map(
    SECTION_CHANGE_KINDS.flatMap((change) =>
      (changes[change] ?? []).map((heading) => [headingKey(heading), change] as const),
    ),
  );
  // A heading is sent once, in one of the two lists (the input check), so its key says which position is meant.
  return groupBy(
    SECTION_CHANGES,
    sentHeadings(input, new Set(changeOf.keys())).map(({ key, position }) => [changeOf.get(key)!, position] as const),
  );
}

const sentSections = (input: SaveRequest): readonly SentSection[] => input.sections ?? input.upsertSections ?? [];

function* sourcePositions(section: SentSection, index: number, ids: ReadonlySet<string>) {
  for (const [position, id] of section.sourceSessionIds.entries()) {
    if (ids.has(id)) yield [String(index), position] as const;
  }
}

/** The store lists the trimmed sections in the order sent, by heading; only a section over the limit is trimmed. */
function droppedSourcesOf(input: SaveRequest, dropped: NonNullable<SavedResult["droppedSourceSessionIds"]>) {
  const rest = [...dropped];
  return groupBy(
    SENT_SOURCES,
    sentSections(input).flatMap((section, index) => {
      const next = rest[0];
      if (
        next?.heading !== section.heading ||
        new Set(section.sourceSessionIds).size <= KNOWLEDGE_PAGE_SECTION_SOURCE_LIMIT
      ) {
        return [];
      }
      rest.shift();
      return [...sourcePositions(section, index, new Set(next.sessionIds))];
    }),
  );
}

function putPage(receipt: Pick<Receipt<{ readonly page: typeof PAGE }>, "put">, page: KnowledgePageRecord): void {
  if (page.unreadable) receipt.put("page.unreadable", page.unreadable);
  receipt.put("page.slug", page.slug);
  receipt.put("page.version", count(page.version));
  receipt.put("page.status", page.status);
  receipt.put("page.newSessionCount", count(page.newSessionCount));
  if (page.needsReview) receipt.put("page.needsReview", true);
  if (page.updateRequestsWaiting) receipt.put("page.updateRequestsWaiting", count(page.updateRequestsWaiting));
}

function putSplit(
  receipt: Pick<Receipt<{ readonly splitSuggestion: typeof SPLIT }>, "put">,
  split: KnowledgePageLimits["splitSuggestion"],
): void {
  if (!split) return;
  receipt.put("splitSuggestion.near", split.near);
  receipt.put("splitSuggestion.headings", count(split.headings.length));
}

function pageNotFoundReceipt(around: ReceiptSurroundings): Record<string, unknown> {
  const receipt = new Receipt(PAGE_NOT_FOUND);
  receipt.put("outcome", "not_found");
  receipt.put("next", "work_request_knowledge_page_update");
  putServer(receipt, around.server);
  return receipt.value;
}

/** A refused token or cursor: `code` says why; both shapes hold the same leaves. */
function refusedReceipt(
  result: Extract<SaveResult | CheckedResult, { outcome: "invalid_review_token" | "invalid_cursor" }>,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  const receipt = new Receipt(result.outcome === "invalid_cursor" ? INVALID_CURSOR : INVALID_TOKEN);
  receipt.put("outcome", result.outcome);
  receipt.put("code", result.code);
  putServer(receipt, around.server);
  return receipt.value;
}

export function toKnowledgePageRequestReceipt(
  result: RequestResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "invalid_page") {
    const receipt = new Receipt(REQUEST_SHAPES.invalid_page);
    receipt.put("outcome", result.outcome);
    receipt.put("code", "needs_title_and_question");
    putServer(receipt, around.server);
    return receipt.value;
  }
  const receipt = new Receipt(REQUEST_SHAPES.knowledge_page_update_requested);
  receipt.put("outcome", result.outcome);
  putPage(receipt, result.page);
  if (result.notChanged) receipt.put("notChanged", result.notChanged);
  putNotes(receipt, { notChanged: result.notChanged });
  putRedactions(receipt, result.redactions);
  putServer(receipt, around.server);
  return receipt.value;
}

function savedReceipt(input: SaveRequest, result: SavedResult, around: ReceiptSurroundings): Record<string, unknown> {
  const receipt = new Receipt(SAVE_SHAPES.knowledge_page_saved);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  if (result.unreadable) receipt.put("unreadable", result.unreadable);
  putPage(receipt, result.page);
  if (result.sectionChanges) {
    receipt.put("sectionChanges", sectionChangesOf(input, result.sectionChanges));
    receipt.put("next", "work_get_knowledge_page_context");
  }
  putNotes(receipt, result);
  const said = new Set(result.warningCodes);
  // A whole save without a token is a fact of the request, so the request sent again says it too.
  if (input.sections && input.reviewToken === undefined) said.add("missing_review_token");
  if (said.size > 0) {
    receipt.put(
      "warnings",
      KNOWLEDGE_PAGE_WARNING_CODES.filter((code) => said.has(code)),
    );
  }
  if (result.unreadHistory) receipt.put("unreadHistory", count(result.unreadHistory));
  if (result.droppedSourceSessionIds) {
    receipt.put("droppedSources", droppedSourcesOf(input, result.droppedSourceSessionIds));
  }
  putRedactions(receipt, result.redactions);
  if (result.splitSuggestion && result.size) {
    receipt.put("size.sectionCount", count(result.size.sectionCount));
    receipt.put("size.maxSections", count(result.size.maxSections));
    receipt.put("size.contentChars", count(result.size.contentChars));
    receipt.put("size.maxContentChars", count(result.size.maxContentChars));
  }
  putSplit(receipt, result.splitSuggestion);
  putServer(receipt, around.server);
  return receipt.value;
}

export function toKnowledgePageSaveReceipt(
  input: SaveRequest,
  result: SaveResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  switch (result.outcome) {
    case "knowledge_page_saved":
      return savedReceipt(input, result, around);
    case "not_found":
      return pageNotFoundReceipt(around);
    case "skipped":
      return skippedReceipt(result, around);
    case "stored_value_unreadable":
      return valueUnreadableReceipt(result, around);
    case "invalid_review_token":
    case "invalid_cursor":
      return refusedReceipt(result, around);
    case "idempotency_conflict":
      return keyConflictReceipt(result, around);
    case "invalid_sources": {
      const receipt = new Receipt(SAVE_SHAPES.invalid_sources);
      const refused = new Set(result.sessionIds);
      receipt.put("outcome", result.outcome);
      receipt.put(
        "sources",
        groupBy(
          SENT_SOURCES,
          sentSections(input).flatMap((section, index) => [...sourcePositions(section, index, refused)]),
        ),
      );
      receipt.put("idRule", ID_RULE);
      putServer(receipt, around.server);
      return receipt.value;
    }
    case "section_not_found": {
      const receipt = new Receipt(SAVE_SHAPES.section_not_found);
      receipt.put("outcome", result.outcome);
      const missing = sentHeadings(input, new Set(result.headings.map(headingKey)));
      receipt.put("missing", headingPositions(missing));
      putServer(receipt, around.server);
      return receipt.value;
    }
    case "page_limit_exceeded": {
      const receipt = new Receipt(SAVE_SHAPES.page_limit_exceeded);
      receipt.put("outcome", result.outcome);
      receipt.put(
        "code",
        result.sectionCount === 0
          ? "no_sections"
          : result.sectionCount > result.maxSections
            ? "too_many_sections"
            : "too_much_content",
      );
      receipt.put("sectionCount", count(result.sectionCount));
      receipt.put("maxSections", count(result.maxSections));
      receipt.put("contentChars", count(result.contentChars));
      receipt.put("maxContentChars", count(result.maxContentChars));
      putSplit(receipt, result.splitSuggestion);
      putServer(receipt, around.server);
      return receipt.value;
    }
    case "version_conflict": {
      const receipt = new Receipt(SAVE_SHAPES.version_conflict);
      receipt.put("outcome", result.outcome);
      receipt.put("baseVersion", count(result.baseVersion));
      receipt.put("currentVersion", count(result.currentVersion));
      receipt.put("next", "work_get_knowledge_page_context");
      if (result.changedHeadings) {
        const changed = new Set(result.changedHeadings.map(headingKey));
        const sent = sentHeadings(input, changed);
        receipt.put("changed", headingPositions(sent));
        // Zero is said too: without the count, what changed since that version is not known.
        receipt.put("changedElsewhere", count(changed.size - new Set(sent.map(({ key }) => key)).size));
      }
      putServer(receipt, around.server);
      return receipt.value;
    }
  }
}

export function toKnowledgePageCheckedReceipt(
  result: CheckedResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "not_found") return pageNotFoundReceipt(around);
  if (result.outcome === "stored_value_unreadable") return valueUnreadableReceipt(result, around);
  if (result.outcome !== "knowledge_page_checked") return refusedReceipt(result, around);
  const { page } = result;
  const receipt = new Receipt(CHECKED_SHAPES.knowledge_page_checked);
  receipt.put("outcome", result.outcome);
  putPage(receipt, page);
  if (page.checkedThrough) {
    const sessionId = within(page.checkedThrough.sessionId, ID);
    receipt.put("page.checkedThrough.sessionId", sessionId);
    if (!sessionId) receipt.put("page.checkedThrough.sessionIdOmitted", "too_wide");
    receipt.put("page.checkedThrough.completedAt", storedInstant(page.checkedThrough.completedAt));
  }
  receipt.put("page.sourcedThrough", storedInstant(page.sourcedThrough));
  if (result.warningCodes) receipt.put("warnings", result.warningCodes);
  putServer(receipt, around.server);
  return receipt.value;
}

/**
 * The widest answer of each outcome in either channel: the largest is within AGENT_ANSWER_CHARACTERS.
 *
 * @internal test-only
 */
export const KNOWLEDGE_PAGE_RECEIPT_BOUNDS = {
  work_request_knowledge_page_update: answerBounds(REQUEST_SHAPES),
  work_save_knowledge_page: answerBounds(SAVE_SHAPES),
  work_mark_knowledge_page_checked: answerBounds(CHECKED_SHAPES),
};
