import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  cutToItems,
  isPrivateBlock,
  listTextOf,
  privateSelectionFieldOf,
  type KeyConflictCause,
  type PrivateSelection,
  type PrivateSelectionField,
  type PrivateSelectionRejectedResult,
  type PrivateTagWarnings,
  type RedactionSummary,
  type SessionSideEffects,
} from "@work-intelligence/core";
import { hashDatabase } from "./query/cursor-codec.js";
import { readConnectionDatabaseId } from "./data-revision-cache.js";
import type { TextSource } from "./replaced-text.js";
import { REASON_ZH } from "./result-reason-text.js";
import { ONE_MARKER, ruledItems, type SelectedBlocks } from "./secret-redaction.js";

/**
 * The revision of a Session as the API carries it: the database identity (its hash, as cursors carry it) and the
 * row's `change_seq`, which the row's own trigger moves on every write (migration 67). A private selection is made
 * against it: the counter never goes back, so a Session changed and changed back has a revision it never had.
 */
export function sessionRevision(databaseId: string, changeSeq: number): string {
  return `${hashDatabase(databaseId)}.${changeSeq}`;
}

/** The current revision of one Session (a primary-key seek), or undefined when it is gone. */
export function readSessionRevision(db: DatabaseSync, sessionId: string): string | undefined {
  const row = db.prepare("SELECT change_seq FROM sessions WHERE id = ?").get(sessionId) as
    { change_seq: number } | undefined;
  return row ? sessionRevision(readConnectionDatabaseId(db), row.change_seq) : undefined;
}

export type SelectedByField = Map<PrivateSelectionField, Array<readonly [number, number]>>;
type SelectionProblem = Exclude<PrivateSelectionRejectedResult["reason"], "stale_version" | "version_required">;

/**
 * The selected ranges per field, each field under its one identity, or why the selection cannot be taken. `texts`
 * holds the text each field the write sends will hold. Every range is one whole block of its field's text, and the
 * ranges of a field are in order and apart. Reads no stored state: for a write that sends its fields whole, the text
 * a field will hold is the text sent.
 */
export function selectedBlocks(
  selection: PrivateSelection | undefined,
  texts: ReadonlyMap<PrivateSelectionField, string>,
  fallback?: PrivateSelectionField,
): { blocks: SelectedByField } | { reason: SelectionProblem } {
  const blocks: SelectedByField = new Map();
  for (const block of selection?.blocks ?? []) {
    const field = privateSelectionFieldOf(block.field, fallback);
    const text = field === undefined ? undefined : texts.get(field);
    if (field === undefined || text === undefined) return { reason: "field_not_written" };
    if (!isPrivateBlock(text, block.start, block.end)) return { reason: "not_a_block" };
    const list = blocks.get(field) ?? [];
    const last = list[list.length - 1];
    if (last && block.start < last[1]) return { reason: "not_a_block" };
    list.push([block.start, block.end]);
    blocks.set(field, list);
  }
  return { blocks };
}

/** The selected ranges of the fields under `prefix`, keyed by the rest of the field's name: a document's own paths. */
export function selectedUnder(blocks: SelectedByField, prefix: string): Map<string, SelectedBlocks> {
  const under = new Map<string, SelectedBlocks>();
  for (const [field, list] of blocks) if (field.startsWith(prefix)) under.set(field.slice(prefix.length), list);
  return under;
}

const SELECTION_MESSAGES: Record<PrivateSelectionRejectedResult["reason"], string> = {
  stale_version:
    "The Session was written since it was read, so the private selection no longer names its text. Nothing was stored. Read the Session again, select the block again and resend with its revision.",
  not_a_block:
    "A selected range is not one whole <private>…</private> block of the text its field would hold, or two ranges of a field overlap or are out of order. Nothing was stored.",
  field_not_written:
    "A selected range names a field this write does not send. A field that is not sent stays as it is, so nothing in it can be selected. Nothing was stored.",
  version_required:
    "This write sends a field whole that would still hold a <private> tag as text, and names no revision, so it may write back text hidden since you read it. Nothing was stored. Read the Session again, build the field from what you read, and resend it with privateSelection { baseVersion: its writeRevision, blocks: [the blocks to hide, or none] } and the same idempotencyKey.",
};

export function privateSelectionRejected(
  sessionId: string,
  idempotencyKey: string,
  reason: PrivateSelectionRejectedResult["reason"],
  currentVersion: string,
): PrivateSelectionRejectedResult {
  return {
    outcome: "private_selection_rejected",
    sessionId,
    idempotencyKey,
    reason,
    ...(reason === "version_required" ? {} : { currentVersion }),
    message: SELECTION_MESSAGES[reason],
  };
}

/**
 * Rule b: a field sent whole that the write leaves holding a private tag as text must name the revision it was read
 * at. `stored` is what the write's masking counted in the fields it sent (`UnpairedTag` counts of the result): every tag
 * of such a field not hidden by a selection. With no tag left a write needs no revision, as before 1.8.
 */
export function leavesTagsAsText(
  selection: PrivateSelection | undefined,
  stored: ReadonlyArray<{ unclosed: number; stray: number }>,
): boolean {
  return selection === undefined && stored.some((tags) => tags.unclosed + tags.stray > 0);
}

function sha256(text: string): string {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

/**
 * What tells one request from another under the same idempotencyKey. `parts` are the request's mode, its text masked
 * as this operation masks it (so the print holds nothing the store would not), and its selection. Two requests with
 * one print store the same text under the same authority; a keyless hash, so it reads the same on any computer.
 */
export function requestFingerprint(parts: readonly unknown[]): string {
  return sha256(JSON.stringify(parts));
}

/**
 * What an update log row keeps of its request, in the column that once kept the request's text: the print, and what
 * the write earned that holds no text (marker counts by kind, the warning's field names and counts). A row written
 * before prints keeps `legacy`, the hash of the masked text it held.
 */
export interface UpdateLogEntry {
  fingerprint?: string;
  legacy?: string;
  redactions?: RedactionSummary;
  warnings?: PrivateTagWarnings;
  /** Who made the update; absent in a row written before 1.8 kept it. */
  source?: TextSource;
  replaced?: SessionSideEffects["replaced"];
}

const ENTRY_MARK = "wiUpdateLog";

export function updateLogEntryOf(entry: UpdateLogEntry): string {
  return JSON.stringify({ [ENTRY_MARK]: 2, ...entry });
}

/**
 * The one reading of a log cell, for rows written here, rows an upgrade found and rows an older file brings in: a cell
 * from before prints held the masked request text, and reads as the hash of it. The writer's intent cannot be rebuilt
 * from masked text, so such a row is confirmed only by the rule it was written under (`replayVerdict`).
 *
 * `keptCopies` tells the two apart where the cell alone cannot: a summary row from before prints kept the text its
 * write made (never empty), and a row written here keeps none, so a cell of free text that happens to read as an entry
 * is still a row from before. A work summary cell from before prints is a document of the five sections and can hold
 * no entry mark.
 */
export function readUpdateLogEntry(stored: string, keptCopies = false): UpdateLogEntry {
  if (!keptCopies && stored.startsWith(`{"${ENTRY_MARK}":2`)) {
    try {
      return JSON.parse(stored) as UpdateLogEntry;
    } catch {
      // Not an entry after all: read as a row from before.
    }
  }
  return { legacy: sha256(stored) };
}

export type ReplayVerdict = "replay" | "conflict" | "unconfirmed";

/**
 * Whether a request under a key already used is that key's request. A row with a print: the prints are equal. A row
 * from before prints: the old rule, the request masked as a new text equals the masked text the row held, and only
 * for a request without a selection (none existed then). Anything else under such a row cannot be confirmed: the key
 * stays taken.
 */
export function replayVerdict(
  entry: UpdateLogEntry | undefined,
  fingerprint: string,
  legacyRequest: string | undefined,
): ReplayVerdict {
  if (entry?.fingerprint !== undefined) return entry.fingerprint === fingerprint ? "replay" : "conflict";
  if (entry?.legacy !== undefined && legacyRequest !== undefined && sha256(legacyRequest) === entry.legacy) {
    return "replay";
  }
  return "unconfirmed";
}

/** What the write did beside what it was asked, for a repeat of it. */
export function loggedEffects({ replaced }: UpdateLogEntry): SessionSideEffects {
  return replaced ? { replaced } : {};
}

const UNCONFIRMED_KEY_REASON = REASON_ZH.updateKeyUnconfirmed;

/** Why a used key is refused, as a code and as a sentence: `differs` is the operation's own for another request. */
export function keyConflict(
  verdict: Exclude<ReplayVerdict, "replay">,
  differs: string,
): { cause: KeyConflictCause; reason: string } {
  return verdict === "unconfirmed"
    ? { cause: "unconfirmed", reason: UNCONFIRMED_KEY_REASON }
    : { cause: "content_differs", reason: differs };
}

/** A block a write hid: its field, its text there, and, when it runs across items of a list, its part in each. */
export interface HiddenBlock {
  field: PrivateSelectionField;
  literal: string;
  parts?: string[];
}

/**
 * The blocks a write hid in one field, what `hideSessionCopies` looks for in the Session's other cells: `items` are
 * the field as the write sent it (a text is a list of one) and `blocks` the selected ranges of their joined text. A
 * copy was stored with the content rules applied, so each block is read from the items with those applied too, its
 * edges moved by position (`ruledItems`): where a rule took a tag or words at an edge, the block starts or ends with
 * that marker. A block that is nothing but one marker names no words and is not sought.
 */
export function hiddenBlocks(
  field: PrivateSelectionField,
  items: readonly string[],
  blocks: ReadonlyArray<readonly [number, number]> | undefined,
): HiddenBlock[] {
  if (!blocks?.length) return [];
  // A title or a summary is stored as one text, every other field inside a document: each is read as it is stored.
  const ruled = ruledItems(items, field !== "title" && field !== "summary");
  const edges: Array<{ from: number; to: number; start: number; end: number }> = [];
  cutToItems(items, blocks).forEach((fragments, item) => {
    for (const [start, end, block] of fragments) {
      const edge = (edges[block] ??= { from: item, to: item, start, end });
      edge.to = item;
      edge.end = end;
    }
  });
  return edges.flatMap(({ from, to, start, end }) => {
    const first = ruled[from]!.place(start, false);
    const last = ruled[to]!.place(end, true);
    if (from === to) {
      const literal = ruled[from]!.value.slice(first, last);
      return ONE_MARKER.test(literal) ? [] : [{ field, literal }];
    }
    const middle = ruled.slice(from + 1, to).map((item) => item.value);
    const parts = [ruled[from]!.value.slice(first), ...middle, ruled[to]!.value.slice(0, last)];
    return [{ field, literal: listTextOf(parts), parts }];
  });
}
