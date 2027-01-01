import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { KnowledgeRecord, KnowledgeSnapshot, ReplacedText, UpdateKnowledgeInput } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { prepared } from "./prepared-statements.js";
import { readFields } from "./stored-fields.js";
import { isTexts } from "./stored-json.js";

/*
 * What a person wrote in a Knowledge item, when the write of an Agent replaces it (#747): the rule of
 * `replaced-text.ts`, with the item's history in the place of the marks, since it says who wrote each snapshot.
 *
 *   adds(r,x)   ⟺ x ∈ after(r) ∖ before(r)
 *   proven(x,f) ⟺ every row can be read ∧ one has no before ∧ ∃ r : adds(r,x) ∧ ∀ r : adds(r,x) ⟹ an Agent wrote r
 *   told(f)     ⟺ the writer is an Agent ∧ ∃ x ∈ old(f) ∖ new(f) : ¬proven(x,f)
 *
 * No order is asked: an import makes one history of two computers' (their clocks and their numbers are their own), and
 * none tells whether the last to add x was the only one. A row without a writer is of a version before this one, or no
 * person's or Agent's. So a text can be told that is the user's no more, or was only once: it "may be the user's".
 */
const TEXT_FIELDS = ["kind", "title", "body", "tags", "references", "appliesTo"] as const;
type TextField = (typeof TEXT_FIELDS)[number];
/** The items a write takes away, by field. */
type Lost = Map<TextField, Set<unknown>>;

interface HistoryRow {
  changesNothing: boolean;
  before?: KnowledgeRecord;
  after: KnowledgeSnapshot;
}

/** The items of a text or a list as it is stored; undefined where it cannot be read. */
function itemsOf(value: unknown): readonly string[] | undefined {
  if (value === undefined || value === null || value === "") return [];
  if (typeof value === "string") return [value];
  return isTexts(value) ? value : undefined;
}

function lostItems(before: KnowledgeRecord, next: KnowledgeRecord, fields: readonly TextField[]): Lost {
  const lost: Lost = new Map();
  for (const field of fields) {
    if (isDeepStrictEqual(before[field], next[field])) continue;
    const after = new Set<unknown>(itemsOf(next[field]));
    // What cannot be read is one item, which no row of the history leads to.
    const items = (itemsOf(before[field]) ?? [before[field]]).filter((item) => !after.has(item));
    if (items.length > 0) lost.set(field, new Set(items));
  }
  return lost;
}

/** The history of an item in the order its page shows it, newest first; undefined for a row that cannot be read. */
function* historyOf(db: DatabaseSync, knowledgeId: string): Generator<HistoryRow | undefined> {
  const rows = prepared(
    db,
    `SELECT a.before_json, a.after_json, a.changed_fields_json
       FROM ${throughIndex("idx_knowledge_audit_knowledge_occurred", "a")}
       WHERE a.knowledge_id = ? ORDER BY a.occurred_at DESC, a.sequence DESC, a.walk_seq DESC`,
  ).iterate(knowledgeId) as Iterable<unknown> as Iterable<Record<`${string}_json`, string | null>>;
  for (const { before_json, after_json, changed_fields_json } of rows) {
    const row = { before_json, after_json, changed_fields_json };
    const { values, marks } = readFields("knowledge_audit", row, ["before", "after", "changedFields"]);
    const before = values.before as KnowledgeRecord | undefined;
    const after = values.after as KnowledgeSnapshot | undefined;
    const changesNothing = values.changedFields?.length === 0;
    yield marks.unreadable || !after ? undefined : { changesNothing, ...(before ? { before } : {}), after };
  }
}

/** Whether a row leaves each of `items` proven as far as it goes; `added` takes those it adds. */
function provesItems(row: HistoryRow, field: TextField, items: ReadonlySet<unknown>, added: Set<unknown>): boolean {
  const [had, has] = [itemsOf(row.before?.[field]), itemsOf(row.after[field])];
  if (!had || !has) return false;
  const adds = has.filter((item) => items.has(item) && !had.includes(item));
  for (const item of adds) added.add(item);
  return adds.length === 0 || row.after.writer === "agent";
}

/** The fields of `lost` with an item that is not proven an Agent's. Reads on until each field has one, or to the end. */
function notProven(history: Iterable<HistoryRow | undefined>, lost: Lost): Set<TextField> {
  const open = new Map([...lost].map(([field, items]) => [field, { items, added: new Set<unknown>() }]));
  if (open.size === 0) return new Set();
  let created = false;
  for (const row of history) {
    if (!row) return new Set(lost.keys());
    // Not by the row's action: it is of this row that every item counts as added.
    created ||= !row.before;
    for (const [field, { items, added }] of open) if (!provesItems(row, field, items, added)) open.delete(field);
    if (open.size === 0) break;
  }
  return new Set(
    [...lost.keys()].filter((field) => {
      const { items, added } = open.get(field) ?? {};
      return !created || !items || added!.size < items.size;
    }),
  );
}

/**
 * told(f) for an Agent's write that makes `before` into `next`, asked before the write has its own row. A field the
 * call sends as it is here was perhaps written by the same call, whose answer was lost: it is told as the last write that
 * changed anything told it, where that was an Agent's.
 */
export function replacedKnowledgeText(
  db: DatabaseSync,
  before: KnowledgeRecord,
  next: KnowledgeRecord,
  sent: UpdateKnowledgeInput,
): ReplacedText[] {
  const stands = TEXT_FIELDS.filter(
    (field) => sent[field] !== undefined && isDeepStrictEqual(before[field], next[field]),
  );
  const last = stands.length > 0 ? lostLast(historyOf(db, before.id), before, stands) : new Map();
  const told = notProven(historyOf(db, before.id), new Map([...lostItems(before, next, TEXT_FIELDS), ...last]));
  return TEXT_FIELDS.filter((field) => told.has(field)).map((field) => ({ field }));
}

/**
 * What the last write took away of `fields`, if it was an Agent's; a call that changed nothing is no write. Its own row
 * adds none of it, so the items are judged by the rows of the others. Of a last write that cannot be read, any may have
 * been told.
 */
function lostLast(history: Iterable<HistoryRow | undefined>, now: KnowledgeRecord, fields: readonly TextField[]): Lost {
  for (const row of history) {
    if (!row) return new Map(fields.map((field) => [field, new Set()]));
    if (row.changesNothing) continue;
    return row.before && row.after.writer === "agent" ? lostItems(row.before, now, fields) : new Map();
  }
  return new Map();
}
