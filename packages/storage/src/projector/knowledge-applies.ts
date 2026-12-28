/*
 * The rows of one Knowledge in the path projection. `knowledge_applies` (#612) holds the keys of its stored `appliesTo`
 * (`applies-to-keys.ts`), each with its project (its `walk_seq`) and status: a function of the Knowledge row alone, so
 * a renamed or moved project changes none. A key is a hash and only narrows: a reader joins the live row and runs the
 * matcher on it.
 * `knowledge_waiting` is described in `knowledge-waiting.ts`; an unreadable `appliesTo` leaves it without patterns.
 */
import type { DatabaseSync } from "node:sqlite";
import { appliesToEntryKeys } from "../applies-to-keys.js";
import { MAX_STORED_APPLIES_TO_JSON_BYTES } from "../applies-to-match.js";
import { throughIndex } from "../database-schema.js";
import { prepared, rebound } from "../prepared-statements.js";
import { WAITING_FACTS_SQL, waitingRow, type WaitingFacts } from "./knowledge-waiting.js";
import type { Derived, SkipReason } from "./projector.js";

function storedEntries(text: string): readonly unknown[] | SkipReason {
  try {
    const list: unknown = JSON.parse(text);
    return Array.isArray(list) ? list : list === null ? "json_null" : "invalid_json";
  } catch {
    return "invalid_json";
  }
}

export function deriveKnowledge(db: DatabaseSync, id: string): Derived {
  const row = prepared(
    db,
    `SELECT ${WAITING_FACTS_SQL},
         CASE WHEN octet_length(k.applies_to_json) <= ? THEN k.applies_to_json END AS entries
       FROM ${throughIndex("sqlite_autoindex_knowledge_1", "k")}
       CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = k.project_id
       WHERE k.id = ${rebound()}`,
  ).get(MAX_STORED_APPLIES_TO_JSON_BYTES, id) as (WaitingFacts & { entries: string | null }) | undefined;
  if (!row) return { rows: { knowledge_applies: [], knowledge_waiting: [] } };
  const entries = row.entries === null ? "oversized" : storedEntries(row.entries);
  if (typeof entries === "string") {
    return {
      rows: { knowledge_applies: [], knowledge_waiting: [waitingRow(id, row, [])] },
      skips: [{ reason: entries, projectId: row.project_id }],
    };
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
      knowledge_waiting: [waitingRow(id, row, entries)],
    },
  };
}
