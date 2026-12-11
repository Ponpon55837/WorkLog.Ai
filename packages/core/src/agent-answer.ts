import type { OutstandingItem } from "./index.js";
import { INSTANT_LAYOUT } from "./instant.js";
import { KEYSET_CURSOR_SHAPES, cursorLength, type KeysetCursorShape } from "./keyset-cursor.js";
import type { Completeness } from "./query-contract.js";

/**
 * B: the size of one Agent answer, in JavaScript characters of its serialized JSON. It comes from outside the repository
 * (what an Agent client takes in one tool result), so it is the one constant of budget paging; every list derives its
 * page from it (`k = max{ j <= L : F + w1 + ... + wj <= B }`, `k >= 1`) and its `limit` bound from it (`L`).
 */
export const AGENT_ANSWER_CHARACTERS = 24_000;

/** The length of a value's JSON, which the MCP returns as the text of its answer. */
export function serializedLength(value: unknown): number {
  return JSON.stringify(value).length;
}

/** What frames a list answer's items, beside its outcome and completeness: the project of a scoped read, a first page's total. */
export interface ListFrame {
  project?: { id: string; name: string };
  total?: number;
}

/**
 * What a list read takes besides its cursor and limit to cut its page by its answer's size: `capacity` is B, `frame`
 * gives F for what storage frames the page with, `weigh` an item's size in the answer and, for items that carry what is
 * read once per page, `exact` their exact sizes (`weigh` is then a lower bound; see `KeysetBudget`).
 */
export interface AnswerBudget<Item, Frame = ListFrame> {
  capacity: number;
  frame(frame: Frame): number;
  weigh(item: Item): number;
  exact?(items: readonly Item[]): readonly number[];
}

/** The widest integer a JSON answer can hold, as the cursor length bound takes it. */
const WIDEST_INTEGER = Number.MIN_SAFE_INTEGER;

/**
 * The longest completeness a page of a list can carry: the longer partial reason, the longest cursor of its list and,
 * for each window the read may hit (a search's per-record size, for example), that window at its widest counts.
 */
export function widestCompleteness(shape: KeysetCursorShape, windows: readonly string[] = []): Completeness {
  const [first, ...rest] = windows.map((window) => ({ window, examined: WIDEST_INTEGER, limit: WIDEST_INTEGER }));
  return {
    state: "partial",
    reason: "response_budget",
    nextCursor: "x".repeat(cursorLength(shape)),
    ...(first ? { unresumable: first } : {}),
    ...(rest.length > 0 ? { alsoUnresumable: rest } : {}),
  };
}

/** F of an answer given with no items: its length minus the one separator its first item does not take. */
export function answerFrameLength<Answer extends { readonly items: readonly unknown[] }>(answer: Answer): number {
  return serializedLength(answer) - 1;
}

/**
 * F: an answer without its items, at the longest cursor its list can write and the longer partial reason, minus the
 * one separator its first item does not take (each item's weight counts its separator).
 */
export function listFrameLength(outcome: string, shape: KeysetCursorShape, frame: ListFrame = {}): number {
  return answerFrameLength({
    outcome,
    ...(frame.project ? { project: frame.project } : {}),
    items: [],
    completeness: widestCompleteness(shape),
    ...(frame.total === undefined ? {} : { total: frame.total }),
  });
}

/** w: an item's size in the answer, with the separator before it. */
export function itemWeight(item: unknown): number {
  return serializedLength(item) + 1;
}

/**
 * A request as an Agent reads it in a list or a context: the count of its saved source Sessions in place of their IDs.
 * The IDs are an array as long as the request's period is busy, which no answer bound could hold for every item; the
 * request's own context reads them, page by page.
 */
export type CountedSources<Request extends { sourceSessionIds: string[] }> = Omit<Request, "sourceSessionIds"> & {
  sourceSessionCount: number;
};

/** `CountedSources` of one request. */
export function countedSources<Request extends { sourceSessionIds: string[] }>(
  request: Request,
): CountedSources<Request> {
  const { sourceSessionIds, ...rest } = request;
  return { ...rest, sourceSessionCount: sourceSessionIds.length };
}

/** An outstanding item as an Agent reads it: with a read's project once at the top, its items drop the project fields. */
export type AgentOutstandingItem = (OutstandingItem | Omit<OutstandingItem, "projectId" | "projectName">) & {
  textTruncated?: true;
};

/**
 * The lightest item: every free string empty, times at their one stored width, the shortest status, position 0 and no
 * optional field, with the project read once at the top. @internal test-only: exported for the test that holds the
 * MCP's item form to it.
 */
export const LIGHTEST_OUTSTANDING_ITEM: Omit<OutstandingItem, "projectId" | "projectName"> = {
  id: "",
  sourceSessionId: "",
  sourceSessionTitle: "",
  sourceSessionCompletedAt: INSTANT_LAYOUT,
  position: 0,
  text: "",
  status: "pending",
  createdAt: INSTANT_LAYOUT,
  updatedAt: INSTANT_LAYOUT,
};

/**
 * L = floor((B - F) / w_min): more items than this cannot fit one answer, so it is the only bound `limit` needs. F is
 * the smallest frame (no project, no total), w_min the lightest item.
 */
export const OUTSTANDING_ITEMS_PAGE_LIMIT = Math.floor(
  (AGENT_ANSWER_CHARACTERS - listFrameLength("outstanding_items", KEYSET_CURSOR_SHAPES.outstandingIds)) /
    itemWeight(LIGHTEST_OUTSTANDING_ITEM),
);
