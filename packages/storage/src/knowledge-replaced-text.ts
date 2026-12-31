import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { KnowledgeRecord, KnowledgeSnapshot, ReplacedText } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { prepared } from "./prepared-statements.js";

/*
 * What a person wrote in a Knowledge item, when the write of an Agent replaces it (#747). The item's history keeps the
 * words, and who wrote each snapshot:
 *
 *   last(f)  = the row of the item's history with the greatest sequence whose changed fields hold f
 *   own(f)   ⟺ last(f) is an Agent's ∧ last(f).after[f] = the value f has now
 *   told(f)  ⟺ old(f) ≠ new(f) ∧ old(f) holds something ∧ ¬own(f)
 *
 * A row without a writer is of a version before this one, or no person's or Agent's; its text may be the user's.
 */
const TEXT_FIELDS = ["kind", "title", "body", "tags", "references", "appliesTo"] as const;
type TextField = (typeof TEXT_FIELDS)[number];

/** Those of `fields` with own(f), from the newest row back to where each of them is settled. */
function agentsOwn(db: DatabaseSync, now: KnowledgeRecord, fields: readonly TextField[]): Set<TextField> {
  const left = new Set(fields);
  const own = new Set<TextField>();
  // The order is read from the index alone, and a row's snapshots only when the walk comes to it.
  const newestFirst = prepared(
    db,
    `SELECT a.rowid AS place FROM ${throughIndex("idx_knowledge_audit_knowledge_occurred", "a")}
       WHERE a.knowledge_id = ? ORDER BY a.sequence DESC`,
  ).all(now.id) as Array<{ place: number }>;
  const rowAt = prepared(db, "SELECT after_json, changed_fields_json FROM knowledge_audit WHERE rowid = ?");
  for (const { place } of newestFirst) {
    const row = rowAt.get(place) as { after_json: string; changed_fields_json: string };
    const changed = (JSON.parse(row.changed_fields_json) as string[]).filter((field) => left.has(field as TextField));
    if (changed.length === 0) continue;
    const after = JSON.parse(row.after_json) as Partial<KnowledgeSnapshot>;
    for (const field of changed as TextField[]) {
      left.delete(field);
      if (after.writer === "agent" && isDeepStrictEqual(after[field], now[field])) own.add(field);
    }
    if (left.size === 0) break;
  }
  return own;
}

/** told(f) for an Agent's write that makes `before` into `next`, asked before the write has its own row. */
export function replacedKnowledgeText(
  db: DatabaseSync,
  before: KnowledgeRecord,
  next: KnowledgeRecord,
): ReplacedText[] {
  const replaced = TEXT_FIELDS.filter(
    (field) => before[field].length > 0 && !isDeepStrictEqual(before[field], next[field]),
  );
  if (replaced.length === 0) return [];
  const own = agentsOwn(db, before, replaced);
  return replaced.filter((field) => !own.has(field)).map((field) => ({ field }));
}
