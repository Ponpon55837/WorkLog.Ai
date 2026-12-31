import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { projectListRow, type OutstandingItemStatus, type ProjectDataRow } from "@work-intelligence/core";
import { rankBy } from "./outstanding-item-matching.js";
import { prepared } from "./prepared-statements.js";
import { redactJsonText } from "./secret-redaction.js";
import { parseJson } from "./stored-json.js";

/** A row that stands at a place of a list, or left it: an outstanding item or a Session decision. */
export interface PlacedRow {
  id: string;
  position: number;
  /** NULL while the row is an item of the list; the time it left the list otherwise. */
  retiredAt: string | null;
  text: string;
}

export interface MemberRow extends PlacedRow {
  status: OutstandingItemStatus;
}

export interface Placement {
  position: number;
  retiredAt: string | null;
  text: string;
}

export interface MembershipOptions<Row extends PlacedRow> {
  /** The words the rows take, place by place; the words that identify them when absent. */
  stored?: readonly string[];
  /** Pairs rows left over with places left over, after the pairing by words. */
  adopt?: (
    open: ReadonlyArray<{ index: number; text: string }>,
    unused: readonly Row[],
  ) => ReadonlyArray<[number, Row]>;
  /** When a row that leaves the list left it. */
  retireAt: (row: Row) => string;
  /** Rows whose own place is taken as recorded: each keeps it while it is listed and the list holds its words there. */
  proven?: (row: Row) => boolean;
  /** The order in which the rows that stay take the places of their words; `position` then `id` when absent. */
  zip?: (left: Row, right: Row) => number;
}

interface ClosedCopy {
  status: string;
  retiredAt: string | null;
  updatedAt: string;
}

export interface Membership {
  place: Map<string, Placement>;
  create: Array<{ position: number; text: string }>;
  /** Rows that `adopt` placed. */
  adopted: Set<string>;
}

/**
 * Whether this copy of a row was closed by leaving its list: the write that takes a pending row off its list closes it
 * and gives both times one value. A status someone chose has a later `updated_at`, and an import retires a row at its
 * `created_at`, which no status write can equal.
 */
export function closedByLeaving(row: ClosedCopy): boolean {
  return (
    row.status === "not_needed" && row.retiredAt !== null && Date.parse(row.retiredAt) === Date.parse(row.updatedAt)
  );
}

/**
 * What a write of the list does to the status of a row, `listed` after it: an open row that leaves is closed, and one that
 * leaving had closed is open again. Undefined where its status stands.
 */
export function turnedByList(row: ClosedCopy, listed: boolean): "pending" | "not_needed" | undefined {
  if ((row.retiredAt === null) === listed) return undefined;
  if (listed) return closedByLeaving(row) ? "pending" : undefined;
  return row.status === "pending" ? "not_needed" : undefined;
}

/**
 * Whether all that closed this copy is that it left its list, while the other copy says more. That is nobody's
 * conclusion, so where the list that closed it lost, the other copy stands, whatever either has counted.
 */
export const closedOnlyByList = (copy: ClosedCopy, other: ClosedCopy): boolean =>
  closedByLeaving(copy) && !closedByLeaving(other);

/** What tells how a stored row was closed. */
export const closedCopy = (row: ProjectDataRow): ClosedCopy => ({
  status: String(row.status),
  retiredAt: (row.retired_at ?? null) as string | null,
  updatedAt: String(row.updated_at),
});

/** A recorded position past this is not one a list gave: it counts as the end of the list, so none leaves the safe integers. */
export const MAX_RECORDED_POSITION = 1_000_000;

const STATUS_RANK: Record<OutstandingItemStatus, number> = { pending: 0, completed: 1, not_needed: 2 };
const LONE_SURROGATE = /\p{Cs}/gu;

/** The text as a database stores it: every unpaired surrogate becomes U+FFFD. */
export function wellFormed(text: string): string {
  return text.replace(LONE_SURROGATE, "\uFFFD");
}

/**
 * The items of a stored list, in order: its strings with anything but white space in them. An item's place is its index
 * among these. The migration that introduced `retired_at` filters the same way in SQL.
 */
export function listItems(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  return values.filter((value): value is string => typeof value === "string" && value.trim() !== "").map(wellFormed);
}

function byWords<T extends { text: string }>(entries: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const same = groups.get(entry.text);
    if (same) same.push(entry);
    else groups.set(entry.text, [entry]);
  }
  return groups;
}

const byPlace = (left: PlacedRow, right: PlacedRow) =>
  left.position - right.position || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);

/**
 * The items of one list of a work summary and, place by place, what stands there once it is rewritten as `after`: the
 * places are those of `before`'s items, so an item `after` leaves blank keeps its place. `at` is each item's index in
 * the stored array.
 */
export function rewrittenItems(
  before: string,
  after: string,
  section: "nextSteps" | "decisions" = "nextSteps",
): { before: string[]; after: string[]; at: number[] } {
  const stored = (json: string): unknown[] => {
    const list = parseJson<Record<string, unknown> | null>(json, null)?.[section];
    return Array.isArray(list) ? list : [];
  };
  const original = stored(before);
  const rewritten = after === before ? original : stored(after);
  const pairs = { before: [] as string[], after: [] as string[], at: [] as number[] };
  original.forEach((item, index) => {
    const [text] = listItems([item]);
    if (text === undefined) return;
    const next = rewritten[index];
    pairs.before.push(text);
    pairs.after.push(typeof next === "string" ? wellFormed(next) : text);
    pairs.at.push(index);
  });
  return pairs;
}

function maskedList(items: readonly string[]): string[] {
  return JSON.parse(redactJsonText(JSON.stringify(items)).value) as string[];
}

/**
 * The rows with the words today's rules give them. A row holding the item of `list.before` at its own place takes the
 * words of that item in `list.after`; the rows left are masked together, as one list, so words split across them are
 * found by the rules for words.
 */
export function projectedRows<Row extends { id?: unknown; position?: unknown; text?: unknown }>(
  rows: readonly Row[],
  list: { before: string[]; after: string[] },
): Row[] {
  const full = [...rows];
  const rest: Array<{ index: number; position: number; id: string; text: string }> = [];
  full.forEach((row, index) => {
    const position = Number(row.position);
    const text = String(row.text);
    const words = projectListRow(list.before, list.after, { position, text });
    if (words === undefined) rest.push({ index, position, id: String(row.id), text });
    else full[index] = { ...row, text: words };
  });
  rest.sort((left, right) => left.position - right.position || (left.id < right.id ? -1 : 1));
  const masked = maskedList(rest.map((row) => row.text));
  rest.forEach(({ index }, k) => {
    full[index] = { ...full[index]!, text: masked[k]! };
  });
  return full;
}

/**
 * A Session's own rows as a write under today's rules identifies them, when an older release may have stored them:
 * the listed rows, in place order, are the stored list. A row off the list belongs to no list any more, so it is read
 * alone: beside other rows it would get a context it was not stored in, and a row of today's words would change.
 */
export function readAsStored<Row extends { id: string; position: number; text: string }>(
  rows: readonly Row[],
  listed: (row: Row) => boolean,
): Row[] {
  const list = rows.filter(listed);
  const before = list.map((row) => row.text);
  const read = new Map(projectedRows(list, { before, after: maskedList(before) }).map((row) => [row.id, row]));
  return rows.map((row) => read.get(row.id) ?? { ...row, text: maskedList([row.text])[0]! });
}

/** The items of the list a stored work summary holds; none when it is not JSON. */
export function listItemsOfSummary(json: string): string[] {
  return listItems(parseJson<{ nextSteps?: unknown } | null>(json, null)?.nextSteps);
}

/** Which rows of a Session to keep among rows of the same words: listed rows first, then by status, then by place. */
export function rankListed(left: MemberRow, right: MemberRow): number {
  return (
    Number(left.retiredAt !== null) - Number(right.retiredAt !== null) ||
    STATUS_RANK[left.status] - STATUS_RANK[right.status] ||
    byPlace(left, right)
  );
}

/**
 * Where each row of one Session stands for its list. Rows and places of the same words are paired in order: the rank
 * only decides which rows stay when there are more rows than places, and the rows that stay take the places in the order
 * of `position`, then `id`. Every other row is retired behind the list, at
 * `pos_j = max(n, position_j, pos_(j-1) + 1)` over those rows in that order, a `position_j` past
 * `MAX_RECORDED_POSITION` counting as `n`, so the retired rows keep their order and no two share a place. O(m log m) for m rows and items.
 */
export function membership<Row extends PlacedRow>(
  list: readonly string[],
  rows: readonly Row[],
  rank: (left: Row, right: Row) => number,
  options: MembershipOptions<Row>,
): Membership {
  const stored = options.stored ?? list;
  const taken = new Map<number, Row>();
  const settled = new Set<Row>();
  if (options.proven) {
    for (const row of [...rows].sort(byPlace)) {
      const { position, text, retiredAt } = row;
      if (retiredAt !== null || !options.proven(row) || taken.has(position) || list[position] !== text) continue;
      taken.set(position, row);
      settled.add(row);
    }
  }
  const rowsOf = byWords(rows.filter((row) => !settled.has(row)));
  const indexesOf = byWords(list.map((text, index) => ({ text, index })).filter(({ index }) => !taken.has(index)));
  for (const [text, items] of indexesOf) {
    const candidates = rowsOf.get(text);
    if (!candidates) continue;
    const kept = [...candidates]
      .sort(rank)
      .slice(0, items.length)
      .sort(options.zip ?? byPlace);
    kept.forEach((row, k) => taken.set(items[k]!.index, row));
  }
  const used = new Set([...taken.values()].map((row) => row.id));
  const adopted = new Set<string>();
  if (options.adopt) {
    const open = list.map((text, index) => ({ index, text })).filter(({ index }) => !taken.has(index));
    const unused = rows.filter((row) => !used.has(row.id));
    for (const [index, row] of options.adopt(open, unused)) {
      taken.set(index, row);
      used.add(row.id);
      adopted.add(row.id);
    }
  }
  const place = new Map<string, Placement>();
  const create: Membership["create"] = [];
  list.forEach((_, position) => {
    const row = taken.get(position);
    if (row) place.set(row.id, { position, retiredAt: null, text: stored[position]! });
    else create.push({ position, text: stored[position]! });
  });
  let previous = list.length - 1;
  for (const row of rows.filter((candidate) => !used.has(candidate.id)).sort(byPlace)) {
    const recorded = row.position > MAX_RECORDED_POSITION ? list.length : row.position;
    previous = Math.max(list.length, recorded, previous + 1);
    place.set(row.id, { position: previous, retiredAt: row.retiredAt ?? options.retireAt(row), text: row.text });
  }
  return { place, create, adopted };
}

/**
 * The item rows of a file with when each left the list. A row from before rows recorded leaving takes what an upgrade
 * of the file's own database would write: it left at its `updated_at` when the list gives it no place.
 */
export function withLeavingTimes(rows: readonly ProjectDataRow[], list: readonly string[]): ProjectDataRow[] {
  const unrecorded = rows
    .filter((row) => !Object.hasOwn(row, "retired_at"))
    .map((row) => ({
      id: String(row.id),
      position: Number(row.position),
      retiredAt: null,
      text: String(row.text),
      status: row.status as OutstandingItemStatus,
      updatedAt: String(row.updated_at),
    }));
  if (unrecorded.length === 0) return [...rows];
  const { place } = membership(list, unrecorded, rankListed, { retireAt: (row) => row.updatedAt });
  return rows.map((row) =>
    Object.hasOwn(row, "retired_at") ? row : { ...row, retired_at: place.get(String(row.id))!.retiredAt },
  );
}

/** The tables whose rows hold a place in a list, under a unique index on (Session, `position`). */
type PlacedTable = "outstanding_items" | "session_decisions";

/** Each statement is written out per table, so the ledger of statements that change exported rows sees the table. */
const MOVE_SQL: Record<PlacedTable, string> = {
  outstanding_items: "UPDATE outstanding_items SET position = ? WHERE id = ?",
  session_decisions: "UPDATE session_decisions SET position = ? WHERE id = ?",
};
const PLACE_SQL: Record<PlacedTable, string> = {
  outstanding_items: "UPDATE outstanding_items SET position = ?, retired_at = ?, text = ? WHERE id = ?",
  session_decisions: "UPDATE session_decisions SET position = ?, retired_at = ?, text = ? WHERE id = ?",
};

/**
 * Moves the rows `ids` out of the way, each to the next place nothing holds now or will hold: `taken` is every place a
 * row of the Session stands on and every place a row is about to take. A fixed offset met a row already that far out,
 * or left the safe integers; a free place cannot do either. O(m) for m taken places and rows.
 */
export function moveAside(db: DatabaseSync, table: PlacedTable, ids: readonly string[], taken: Iterable<number>): void {
  const busy = new Set(taken);
  const move = prepared(db, MOVE_SQL[table]);
  let free = 0;
  for (const id of ids) {
    while (busy.has(free)) free += 1;
    move.run(free, id);
    free += 1;
  }
}

/**
 * The only writer of an imported or listed row's `position` and `retired_at` outside the migration. `current` are the
 * Session's rows as they are. Every row that changes first moves aside, then takes its place: the places of `place` are
 * distinct and a row that does not change already stands on its own, so no write meets another row, under an index of
 * the listed rows only or of all rows. Answers the number of rows that changed. It leaves `updated_at` alone: a row of
 * the list moves when its Session's list is written; a row behind the list can also move when an import places another
 * row behind it, with its Session unchanged.
 */
export function applyMembership(
  db: DatabaseSync,
  table: PlacedTable,
  current: readonly PlacedRow[],
  place: ReadonlyMap<string, Placement>,
): number {
  const changed = current.flatMap((row) => {
    const next = place.get(row.id)!;
    const same = next.position === row.position && next.retiredAt === row.retiredAt && next.text === row.text;
    return same ? [] : [{ row, next }];
  });
  if (changed.length === 0) return 0;
  moveAside(
    db,
    table,
    changed.map(({ row }) => row.id),
    [...current.map((row) => row.position), ...changed.map(({ next }) => next.position)],
  );
  const put = db.prepare(PLACE_SQL[table]);
  for (const { row, next } of changed) put.run(next.position, next.retiredAt, next.text, row.id);
  return changed.length;
}

function uuidOfHash(input: readonly unknown[]): string {
  const hex = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * The ID of a row added for an item that has none, the same on every machine that adds it. It hashes the Session and the
 * place only, never words: a hash of words a person later asks to hide would keep them guessable. `used` holds the IDs
 * already taken; the next one is tried then.
 */
export function missingItemId(sessionId: string, position: number, used: ReadonlySet<string>): string {
  let id = uuidOfHash([sessionId, position]);
  for (let attempt = 1; used.has(id); attempt += 1) id = uuidOfHash([sessionId, position, attempt]);
  return id;
}

/** The ID of the creation event of a row added by `missingItemId`. */
export function missingItemEventId(itemId: string): string {
  return uuidOfHash([itemId, "created"]);
}

/**
 * The event of a person who chose, in an import, to keep an item closed that only its list had closed: nothing moved,
 * so its status goes from itself to itself, `at` the time the choice gives the row. It hashes the item and that time,
 * so every computer that makes the choice of one copy writes the same event.
 */
export function keptClosedEvent(item: ProjectDataRow, at: string): ProjectDataRow {
  const id = String(item.id);
  return {
    id: uuidOfHash([id, "kept_closed", at]),
    item_id: id,
    cleanup_request_id: null,
    cleanup_proposal_id: null,
    project_id: item.project_id!,
    actor_session_id: null,
    from_status: "not_needed",
    to_status: "not_needed",
    source: "web",
    created_at: at,
  };
}

/** A row of either side, with whether it is of the side whose list stays. */
export interface SideRow extends PlacedRow {
  winner: boolean;
}

/** The rows with each that stays for another in the place of that one. */
export function swapped<Row extends SideRow>(rows: readonly Row[], swaps: ReadonlyMap<string, string>): Row[] {
  const places = new Map(
    rows.flatMap((row) => {
      const stays = swaps.get(row.id);
      return stays === undefined ? [] : [[stays, row] as const];
    }),
  );
  return rows.map((row) => {
    if (swaps.has(row.id)) return { ...row, winner: false };
    const place = places.get(row.id);
    if (!place) return row;
    return { ...row, position: place.position, retiredAt: place.retiredAt, text: place.text, winner: true };
  });
}

/** The rows of the list that stays before others, and listed ones before those that left. */
export const STANDING = [(row: SideRow) => !row.winner, (row: SideRow) => row.retiredAt !== null] as const;

/** Which rows take which places of the same words. */
export const byWinner = (left: SideRow, right: SideRow): number =>
  rankBy(...STANDING)(left, right) || left.position - right.position || (left.id < right.id ? -1 : 1);
