import type { OutstandingItem } from "./index.js";
import { INSTANT_LAYOUT } from "./instant.js";
import { KEYSET_CURSOR_SHAPES, cursorLength, type KeysetCursorShape } from "./keyset-cursor.js";
import { clipToJsonWidth } from "./json-width.js";
import type { Completeness } from "./query-contract.js";

/**
 * B: the size of one Agent answer, in JavaScript characters of its serialized JSON. It comes from outside the repository
 * (what an Agent client takes in one tool result), so it is the one constant of budget paging; every list derives its
 * page from it (`k = max{ j <= L : F + w1 + ... + wj <= B }`, `k >= 1`) and its `limit` bound from it (`L`).
 */
export const AGENT_ANSWER_CHARACTERS = 24_000;

/**
 * The least room a context leaves for the server status the MCP adds, so its rows are the same for every status up to
 * this width, and for a caller that gives no budget.
 */
export const SERVER_STATUS_RESERVE = 200;

/** The widest JSON text (quotes included) of an id an answer shows; a wider one is counted or marked instead. */
export const AGENT_ID_WIDTH = 66;

/** The widest JSON text (quotes included) of a title or a name an answer shows beside its content. */
export const AGENT_LABEL_WIDTH = 202;

/** `{ [key]: id }`, or the mark `{ [key]Omitted: "too_wide" }`: a cut id would name another record, so none is given. */
export function answerId<Key extends string>(key: Key, id: string, width: number = AGENT_ID_WIDTH): AnswerId<Key> {
  return (serializedLength(id) <= width ? { [key]: id } : { [`${key}Omitted`]: "too_wide" }) as AnswerId<Key>;
}
export type AnswerId<Key extends string> = { [K in Key]?: string } & { [K in `${Key}Omitted`]?: "too_wide" };

/** `{ [key]: text }` within `width`, with the mark `[key]Truncated` when cut; nothing for an absent text. */
export function answerLabel<Key extends string>(
  key: Key,
  text: string | undefined,
  width: number = AGENT_LABEL_WIDTH,
): AnswerLabel<Key> {
  if (text === undefined) return {} as AnswerLabel<Key>;
  const shown = clipToJsonWidth(text, width);
  return { [key]: shown.text, ...(shown.truncated ? { [`${key}Truncated`]: true } : {}) } as AnswerLabel<Key>;
}
export type AnswerLabel<Key extends string> = { [K in Key]?: string } & { [K in `${Key}Truncated`]?: true };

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
export const WIDEST_INTEGER = Number.MIN_SAFE_INTEGER;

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
 * What an answer may cut from a row that does not fit an answer of its own. `lists` in the order they are kept: the
 * prefix runs over their concatenation, so the last one is cut first. `mark` gives the fields that tell a cut list's
 * length, for one the row does not already count. `texts` passes each text through `cut`, the least needed first, and
 * marks what came back shorter; `textMarks` holds every such mark.
 */
export interface RowForm<Row> {
  readonly lists: ReadonlyArray<{
    readonly key: keyof Row;
    mark?(row: Row, total: number, shown: number): Partial<Row>;
  }>;
  readonly textMarks: Partial<Row>;
  texts(row: Row, cut: (text: string) => string): Row;
}

/**
 * A row in at most `room` characters (I2). One that fits is returned itself; else it is `f` (the row without its lists,
 * every mark counted) and the longest prefix of the lists' items `k = max{ j : f + w1 + ... + wj <= room }`, k >= 0.
 * Only when `f` alone is too wide are its texts cut, each by no more than what is still over. The shape is a function of
 * the row and `room` alone, so a caller that gives every page the same `room` shows a row the same on each (I3).
 * One pass over the row: O(|row|) characters. What no form can cut (ids, times, counts) must fit by itself; the test
 * of each entry's widest row holds that.
 */
export function fitRow<Row extends object>(row: Row, room: number, form: RowForm<Row>): Row {
  if (serializedLength(row) <= room) return row;
  const itemsOf = (key: keyof Row) => row[key] as readonly unknown[] | undefined;
  const lists = form.lists.filter(({ key }) => itemsOf(key) !== undefined);
  const bare: Row = { ...row };
  for (const { key, mark } of lists) {
    Object.assign(bare, { [key]: [] }, mark?.(row, itemsOf(key)!.length, 0));
  }
  let over = serializedLength({ ...bare, ...form.textMarks }) - room;
  const fixed =
    serializedLength(bare) <= room
      ? bare
      : form.texts(bare, (text) => {
          if (over <= 0) return text;
          const width = serializedLength(text);
          const cut = clipToJsonWidth(text, Math.max(width - over, serializedLength("")));
          over -= width - serializedLength(cut.text);
          return cut.text;
        });
  let left = room - serializedLength(fixed);
  let full = false;
  const fitted: Row = { ...fixed };
  for (const { key, mark } of lists) {
    const items = itemsOf(key)!;
    let shown = 0;
    while (!full && shown < items.length) {
      const weight = serializedLength(items[shown]) + (shown > 0 ? 1 : 0);
      full = weight > left;
      if (full) break;
      left -= weight;
      shown += 1;
    }
    if (shown < items.length) {
      Object.assign(fitted, { [key]: items.slice(0, shown) }, mark?.(row, items.length, shown));
    } else {
      // A whole list says nothing of a cut: the mark counted above gives way to what the row itself holds.
      for (const field of Object.keys(mark?.(row, items.length, 0) ?? {}) as Array<keyof Row>) {
        if (row[field] === undefined) delete fitted[field];
        else fitted[field] = row[field];
      }
      fitted[key] = row[key];
    }
  }
  return fitted;
}

/**
 * The budget of a list whose rows can be wider than an answer: each item is weighed as `fitRow` gives it in
 * `R = capacity - F - 1` (the frame leaves out the separator a weight counts), so the first row of a page, which paging
 * always takes, fits too. `rowFrame` is the widest frame any page of the read has, for a frame that is wider on the
 * first page than on the others; R comes from it, so it is one number for the whole read.
 */
export function fittedBudget<Item, Row extends object, Frame = ListFrame>(source: {
  capacity: number;
  frame(frame: Frame): number;
  rowFrame?(frame: Frame): number;
  row(item: Item): Row;
  form: RowForm<Row>;
}): { budget: AnswerBudget<Item, Frame>; row(item: Item): Row } {
  // Storage asks for the frame before it weighs the first row.
  let room = 0;
  const row = (item: Item) => fitRow(source.row(item), room, source.form);
  return {
    row,
    budget: {
      capacity: source.capacity,
      frame: (frame) => {
        room = source.capacity - (source.rowFrame ?? source.frame)(frame) - 1;
        return source.frame(frame);
      },
      weigh: (item) => itemWeight(row(item)),
    },
  };
}

/**
 * Max-min fair shares of `room` (progressive filling): in rising order of demand, each takes
 * `min(demand, floor(room left / takers left))`, so what the short ones leave goes to the long ones. Every share is at
 * least `min(demand, floor(room / n))` and the shares sum to at most `room`. O(n log n), the sort.
 */
export function maxMinShares(demands: readonly number[], room: number): number[] {
  const shares = demands.map(() => 0);
  let left = room;
  demands
    .map((demand, index) => ({ demand, index }))
    .sort((a, b) => a.demand - b.demand)
    .forEach(({ demand, index }, taken) => {
      const share = Math.min(demand, Math.floor(left / (demands.length - taken)));
      shares[index] = share;
      left -= share;
    });
  return shares;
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
