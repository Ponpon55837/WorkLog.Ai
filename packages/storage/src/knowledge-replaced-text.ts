import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { KnowledgeRecord, KnowledgeSnapshot, ReplacedText, UpdateKnowledgeInput } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { prepared } from "./prepared-statements.js";
import { isTexts, parseJson, parseStoredObject } from "./stored-json.js";

/*
 * What a person wrote in a Knowledge item, when the write of an Agent replaces it (#747): the rule of
 * `replaced-text.ts`, with the item's history in the place of the marks, since it says who wrote each snapshot.
 *
 *   origin(x,f) = the writer of the newest row of the history with x ∈ after(f) ∖ before(f)
 *   told(f)     ⟺ the writer is an Agent ∧ ∃ x ∈ old(f) ∖ new(f) : origin(x,f) is not an Agent
 *
 * A row without a writer is of a version before this one, or no person's or Agent's; its text may be the user's. So may
 * a text the history does not lead to, or leads to past a row or a list that cannot be read.
 */
const TEXT_FIELDS = ["kind", "title", "body", "tags", "references", "appliesTo"] as const;
type TextField = (typeof TEXT_FIELDS)[number];
/** What is left to find the origin of, by field. */
type Lost = Map<TextField, Set<unknown>>;

interface HistoryRow {
  changed: ReadonlySet<string>;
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

/**
 * The history of an item, newest first: the order is read from the index alone, and a row only when it is asked for.
 * A row that cannot be read is undefined.
 */
function historyOf(
  db: DatabaseSync,
  knowledgeId: string,
): { rows: number; at: (place: number) => HistoryRow | undefined } {
  const places = prepared(
    db,
    `SELECT a.rowid AS place FROM ${throughIndex("idx_knowledge_audit_knowledge_occurred", "a")}
       WHERE a.knowledge_id = ? ORDER BY a.sequence DESC`,
  ).all(knowledgeId) as Array<{ place: number }>;
  const rowAt = prepared(
    db,
    "SELECT before_json, after_json, changed_fields_json FROM knowledge_audit WHERE rowid = ?",
  );
  const at = (index: number): HistoryRow | undefined => {
    const row = rowAt.get(places[index]!.place) as {
      before_json: string | null;
      after_json: string;
      changed_fields_json: string;
    };
    const changed = parseJson<unknown>(row.changed_fields_json, undefined);
    const before = parseStoredObject<KnowledgeRecord>(row.before_json);
    const after = parseStoredObject<KnowledgeSnapshot>(row.after_json);
    if (!isTexts(changed) || !after || (row.before_json !== null && !before)) return undefined;
    return { changed: new Set(changed), ...(before ? { before } : {}), after };
  };
  return { rows: places.length, at };
}

/** The fields of `lost` with an item whose origin is not an Agent, from row `from` back to where each is settled. */
function notAgents(history: ReturnType<typeof historyOf>, from: number, lost: Lost): Set<TextField> {
  const told = new Set<TextField>();
  for (let index = from; index < history.rows && lost.size > 0; index += 1) {
    const row = history.at(index);
    if (!row) break;
    for (const [field, items] of lost) {
      if (!row.changed.has(field)) continue;
      const [had, has] = [itemsOf(row.before?.[field]), itemsOf(row.after[field])].map((list) => list && new Set(list));
      if (!had || !has) {
        told.add(field);
        lost.delete(field);
        continue;
      }
      for (const item of items as Set<string>) {
        if (has.has(item) && had.has(item)) continue;
        items.delete(item);
        if (!has.has(item) || row.after.writer !== "agent") told.add(field);
      }
      if (items.size === 0 || told.has(field)) lost.delete(field);
    }
  }
  return new Set([...told, ...lost.keys()]);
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
  const lost = lostItems(before, next, TEXT_FIELDS);
  if (lost.size === 0 && stands.length === 0) return [];
  const history = historyOf(db, before.id);
  const told = notAgents(history, 0, lost);
  if (stands.length > 0) for (const field of toldLast(history, before, stands)) told.add(field);
  return TEXT_FIELDS.filter((field) => told.has(field)).map((field) => ({ field }));
}

/**
 * Those of `fields` that the last write told, if it was an Agent's; a call that changed nothing is no write. Of a last
 * write that cannot be read, each may have been told.
 */
function toldLast(
  history: ReturnType<typeof historyOf>,
  now: KnowledgeRecord,
  fields: readonly TextField[],
): Set<TextField> {
  for (let index = 0; index < history.rows; index += 1) {
    const row = history.at(index);
    if (!row) return new Set(fields);
    const { changed, before, after } = row;
    if (changed.size === 0) continue;
    if (after.writer !== "agent" || !before) return new Set();
    const written = fields.filter((field) => changed.has(field));
    return notAgents(history, index + 1, lostItems(before, now, written));
  }
  return new Set();
}
