/*
 * The rows of `knowledge_applies` (#612), part of the path projection: the keys of one Knowledge's stored `appliesTo`
 * (`applies-to-keys.ts`), each with its project (its `walk_seq`) and status. A function of the Knowledge row alone, so a renamed or
 * moved project changes none. A key is a hash and only narrows: a reader joins the live row and runs the matcher on it.
 */
import type { DatabaseSync } from "node:sqlite";
import { appliesToEntryKeys } from "../applies-to-keys.js";
import { throughIndex } from "../database-schema.js";
import { MAX_STORED_APPLIES_TO_JSON_BYTES } from "../applies-to-match.js";
import { PROJECT_COLUMN_SQL } from "../query/single-candidate.js";
import type { Derived, SkipReason } from "./projector.js";

function storedEntries(text: string): readonly unknown[] | SkipReason {
  try {
    const list: unknown = JSON.parse(text);
    return Array.isArray(list) ? list : list === null ? "json_null" : "invalid_json";
  } catch {
    return "invalid_json";
  }
}

export function deriveKnowledgeApplies(db: DatabaseSync, id: string): Derived {
  const row = db
    .prepare(
      `SELECT k.project_id, ${PROJECT_COLUMN_SQL("k", "walk_seq")} AS project, k.status,
         CASE WHEN octet_length(k.applies_to_json) <= ? THEN k.applies_to_json END AS entries
       FROM ${throughIndex("sqlite_autoindex_knowledge_1", "k")} WHERE k.id = ?`,
    )
    .get(MAX_STORED_APPLIES_TO_JSON_BYTES, id) as
    { project_id: string; project: number; status: string; entries: string | null } | undefined;
  if (!row) return { rows: { knowledge_applies: [] } };
  const entries = row.entries === null ? "oversized" : storedEntries(row.entries);
  if (typeof entries === "string") {
    return { rows: { knowledge_applies: [] }, skips: [{ reason: entries, projectId: row.project_id }] };
  }
  const keys = new Set(entries.flatMap((entry) => (typeof entry === "string" ? appliesToEntryKeys(entry) : [])));
  return {
    rows: {
      knowledge_applies: [...keys].map((key) => ({
        knowledge_id: id,
        project: row.project,
        status: row.status,
        key_hash: key,
      })),
    },
  };
}
