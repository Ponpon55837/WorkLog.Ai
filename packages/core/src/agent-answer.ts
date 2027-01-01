import type { OutstandingItem } from "./index.js";
import { INSTANT_LAYOUT } from "./instant.js";
import { KEYSET_CURSOR_SHAPES, cursorLength, type KeysetCursorShape } from "./keyset-cursor.js";
import { clipToJsonWidth } from "./json-width.js";
import type { Unreadable } from "./stored-cell.js";
import type { Completeness, PendingCompleteness } from "./query-contract.js";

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

/** The longest project name a write takes; an import can bring a longer one. */
export const PROJECT_NAME_MAX_LENGTH = 120;

/** The widest JSON text of a name a write takes: every character an escape of six, and the quotes. */
const PROJECT_NAME_WIDTH = 6 * PROJECT_NAME_MAX_LENGTH + 2;

/** The longest id of a record that an operation takes; an import can bring a longer one. */
export const RECORD_ID_MAX_LENGTH = 200;

/** `answerId` by what operations take instead of by width: for an answer that has room for any id they take. */
export function answerRecordId<Key extends string>(key: Key, id: string): AnswerId<Key> {
  return answerId(key, id, id.length <= RECORD_ID_MAX_LENGTH ? Infinity : 0);
}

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

/** A row that names its project, with a name no write takes cut and marked, so that no import widens an answer. */
export function withShownProjectName<Row extends { projectName?: string }>(row: Row): Row & AnswerLabel<"projectName"> {
  return { ...row, ...answerLabel("projectName", row.projectName, PROJECT_NAME_WIDTH) };
}

/** `withShownProjectName` for the project itself. */
export function shownProject<Project extends { name: string }>(project: Project): Project & AnswerLabel<"name"> {
  return { ...project, ...answerLabel("name", project.name, PROJECT_NAME_WIDTH) };
}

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
 * for each window the read may hit (a search's per-record size, for example), that window at its widest counts. A read
 * that knows its answer is `pending` passes that state: the form then carries its projection and reason instead.
 */
export function widestCompleteness(
  shape: KeysetCursorShape,
  windows: readonly string[] = [],
  pending?: Pick<PendingCompleteness, "projection" | "reason">,
): Completeness {
  const [first, ...rest] = windows.map((window) => ({ window, examined: WIDEST_INTEGER, limit: WIDEST_INTEGER }));
  return {
    ...(pending
      ? { state: "pending" as const, projection: pending.projection, reason: pending.reason }
      : { state: "partial" as const, reason: "response_budget" as const }),
    nextCursor: "x".repeat(cursorLength(shape)),
    ...(first ? { unresumable: first } : {}),
    ...(rest.length > 0 ? { alsoUnresumable: rest } : {}),
  };
}

/**
 * H: the most of an answer its frame may reserve, so rows always get the other half. Beside rows, a frame of ordinary
 * text is far narrower and never cut. A wider one (an imported text of any length, titles full of escaped characters) is legal: it
 * is sent whole when the page's rows leave the room, else `fitAnswer` cuts it.
 */
export const ANSWER_FRAME_LIMIT = Math.floor(AGENT_ANSWER_CHARACTERS / 2);

/**
 * F of an answer given with no items: its length, at most H, minus the one separator its first item does not take. A
 * read reserves the F of its widest frame w; a page's own frame a <= w that is wider than F is cut by `fitAnswer` when its rows leave no more room.
 */
export function answerFrameLength<Answer extends { readonly items: readonly unknown[] }>(answer: Answer): number {
  return Math.min(serializedLength(answer), ANSWER_FRAME_LIMIT) - 1;
}

/** What `fields` add to an answer that already has others: the `server` status, or a list bounded on its own. */
export function addedLength(fields: object): number {
  return serializedLength(fields) - 1;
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
 * How a row that does not fit an answer of its own is cut. `lists` in the order they are kept: the prefix runs over
 * their concatenation, so the last one is cut first. `mark` gives the fields that tell a cut list's length, for one the
 * row does not already count. `textMarks` names the mark of a text cut under a top-level key; under any other key it is
 * `textTruncated`. No text is named here to be cut: `fitRow` finds every one, so a new field needs no entry.
 */
export interface RowForm<Row> {
  readonly lists: ReadonlyArray<{
    readonly key: keyof Row;
    mark?(row: Row, total: number, shown: number): Partial<Row>;
  }>;
  readonly textMarks?: Partial<Record<keyof Row, string>>;
}

/** The width of an empty text: its quotes. */
const EMPTY_WIDTH = serializedLength("");
/** The width of a record's id, wider than a time and any state. */
const ID_WIDTH = serializedLength("00000000-0000-0000-0000-000000000000");

/** `value` with every string in it, at any depth and under any key, passed through `text`; keys stay as they are. */
function mapTexts(value: unknown, text: (value: string) => string): unknown {
  if (typeof value === "string") return text(value);
  if (Array.isArray(value)) return value.map((item) => mapTexts(item, text));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapTexts(item, text)]));
}

/**
 * Max-min allocation: `max{ L : min(w1, L) + ... + min(wn, L) <= room }`, Infinity when all fit, by one scan of
 * the widths in ascending order: each takes its width while that is within an equal share of what is left, and the
 * first that is not sets L to the share. O(n log n).
 */
function widestCommonWidth(widths: readonly number[], room: number): number {
  let left = room;
  const ascending = [...widths].sort((one, other) => one - other);
  for (const [index, width] of ascending.entries()) {
    const share = Math.floor(left / (ascending.length - index));
    if (width > share) return share;
    left -= width;
  }
  return Infinity;
}

/**
 * `row` with each of its texts cut to L, the widest one width for all of them that keeps the row, with every mark it
 * could take, in `room`. So the widest texts are cut first, and one narrower than L (an id, a time) is not touched.
 * No L exists when the row is too wide even with every text empty (the answer's frame alone can leave no room): the row
 * cannot fit, so only the texts wider than an id are emptied, and a reader can still tell which record it is.
 */
function cutTexts<Row extends object>(row: Row, room: number, marks: RowForm<Row>["textMarks"] = {}): Row {
  const markOf = (key: string): string => marks[key as keyof Row] ?? "textTruncated";
  const widths: number[] = [];
  mapTexts(row, (text) => {
    widths.push(serializedLength(text));
    return text;
  });
  const everyMark = Object.fromEntries(["", ...Object.keys(marks)].map((key) => [markOf(key), true]));
  const fixed = serializedLength({ ...row, ...everyMark }) - widths.reduce((sum, width) => sum + width, 0);
  const width = widestCommonWidth(widths, room - fixed);
  const cut: Record<string, unknown> = {};
  const cutMarks: Record<string, true> = {};
  for (const [key, value] of Object.entries(row)) {
    cut[key] = mapTexts(value, (text) => {
      if (width < EMPTY_WIDTH && serializedLength(text) <= ID_WIDTH) return text;
      const shown = clipToJsonWidth(text, width);
      if (shown.truncated) cutMarks[markOf(key)] = true;
      return shown.text;
    });
  }
  return { ...cut, ...cutMarks } as Row;
}

/**
 * A row in at most `room` characters (I2). One that fits is returned itself; else it is `f` (the row without its lists,
 * every mark counted) and a prefix of the lists' items, `k = max{ j : f + w1 + ... + wj <= room }`, k >= 0. The marks
 * are reserved before the items are counted, so a list whose mark is not needed in the end may show one item fewer than
 * would fit. Only when `f` alone is too wide are its texts cut (`cutTexts`), and a cut row always has a mark.
 * The shape is a function of the row and `room` alone (I3): within one walk, while the request and the server status
 * stay the same, a caller gives every page the same `room`, and a row looks the same on whatever page it lands.
 * O(|row| + n log n) for n texts. Known limit: a text is never narrower than its quotes and a key is not cut, so a row
 * of thousands of texts or unknown keys (only an import file edited by hand has one) can still be wider than `room`.
 */
export function fitRow<Row extends object>(row: Row, room: number, form: RowForm<Row>): Row {
  if (serializedLength(row) <= room) return row;
  const itemsOf = (key: keyof Row) => row[key] as readonly unknown[] | undefined;
  const lists = form.lists.filter(({ key }) => itemsOf(key) !== undefined);
  const bare: Row = { ...row };
  for (const { key, mark } of lists) {
    Object.assign(bare, { [key]: [] }, mark?.(row, itemsOf(key)!.length, 0));
  }
  const fixed = serializedLength(bare) <= room ? bare : cutTexts(bare, room, form.textMarks);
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
 * An answer as it is sent, in at most B with the `added` characters the caller appends to it. One that fits is returned
 * itself; else the texts of its frame (all but the fields named by `rows`) are cut in the room those fields leave, and
 * the frame is marked `textTruncated`. No frame field is named here, so a new one needs no entry.
 * It fits whenever the rows took at most B - F - added, F = min(w, H) for the read's widest frame w: a frame no wider
 * than F is whole, a wider one has at least F = H left, and an answer without rows has all of B. So a few texts of any
 * length are cut long before a cursor, an id or a time (`cutTexts`, with its known limit).
 */
export function fitAnswer<Answer extends object>(answer: Answer, rows: ReadonlyArray<keyof Answer>, added = 0): Answer {
  const whole = serializedLength(answer);
  if (whole + added <= AGENT_ANSWER_CHARACTERS) return answer;
  const present = rows.filter((key) => answer[key] !== undefined);
  const frame: Answer = { ...answer, ...Object.fromEntries(present.map((key) => [key, []])) };
  const taken = whole - serializedLength(frame);
  const cut = cutTexts(frame, AGENT_ANSWER_CHARACTERS - taken - added);
  return { ...cut, ...Object.fromEntries(present.map((key) => [key, answer[key]])) };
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
 * Max-min fair shares of `room`: `min(demand, L)`, L the widest common share that fits (`widestCommonWidth`), so what the
 * short ones leave goes to the long ones. Every share is at least `min(demand, floor(room / n))` and the shares sum to at
 * most `room`. O(n log n).
 */
export function maxMinShares(demands: readonly number[], room: number): number[] {
  const widest = widestCommonWidth(demands, room);
  return demands.map((demand) => Math.min(demand, widest));
}

/**
 * A request as an Agent reads it in a list or a context: the count of its saved source Sessions in place of their IDs.
 * The IDs are an array as long as the request's period is busy, which no answer bound could hold for every item; the
 * request's own context reads them, page by page.
 */
export type CountedSources<Request extends { sourceSessionIds: string[] }> = Omit<Request, "sourceSessionIds"> & {
  /** Left out where the list cannot be read, which `unreadable` of the request says. */
  sourceSessionCount?: number;
};

/** `CountedSources` of one request. */
export function countedSources<Request extends { sourceSessionIds: string[] } & Unreadable<string>>(
  request: Request,
): CountedSources<Request> {
  const { sourceSessionIds, ...rest } = request;
  return request.unreadable?.includes("sourceSessionIds")
    ? rest
    : { ...rest, sourceSessionCount: sourceSessionIds.length };
}

/**
 * An item of the Agent's list: the title and time of the Sessions it names and its project are said once a page or an
 * answer, and its status once an answer.
 */
export type AgentOutstandingItem = Omit<
  OutstandingItem,
  | "status"
  | "sourceSessionTitle"
  | "sourceSessionCompletedAt"
  | "projectId"
  | "projectName"
  | "updatedAt"
  | "closedBySession"
  | "closedByReview"
> & {
  /** The entry of `closedBySession` in the page's dictionary. */
  closedBySessionId?: string;
  /** Absent when it is `createdAt`: the item is as it was made. */
  updatedAt?: string;
  textTruncated?: true;
};

/**
 * The lightest item of the Agent's list: every free string empty, times at their one stored width, position 0 and no
 * optional field. Its Session's title and time and its project are said once a page, its status once an answer.
 * @internal test-only: exported for the test that holds the MCP's item form to it.
 */
export const LIGHTEST_OUTSTANDING_ITEM: AgentOutstandingItem = {
  id: "",
  sourceSessionId: "",
  position: 0,
  text: "",
  createdAt: INSTANT_LAYOUT,
};

/**
 * The lightest page dictionary, of the one Session a page with items names at least, its project read once at the top.
 * @internal test-only: exported for the same test.
 */
export const LIGHTEST_OUTSTANDING_SESSIONS = { "": { title: "", completedAt: INSTANT_LAYOUT } };

/**
 * L = floor((B - F) / w_min): more items than this cannot fit one answer, so it is the only bound `limit` needs. F is
 * the smallest frame (no project, no total; the shortest status and the lightest dictionary), w_min the lightest item.
 */
export const OUTSTANDING_ITEMS_PAGE_LIMIT = Math.floor(
  (AGENT_ANSWER_CHARACTERS -
    listFrameLength("outstanding_items", KEYSET_CURSOR_SHAPES.outstandingIds) -
    addedLength({ status: "pending" }) -
    addedLength({ sessions: LIGHTEST_OUTSTANDING_SESSIONS })) /
    itemWeight(LIGHTEST_OUTSTANDING_ITEM),
);
