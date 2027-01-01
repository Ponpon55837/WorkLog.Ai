/*
 * The rows of one Knowledge in the path projection. `knowledge_applies` (#612) holds the keys of its stored `appliesTo`
 * (`applies-to-keys.ts`), each with its project (its `walk_seq`) and status: a function of the Knowledge row alone, so
 * a renamed or moved project changes none. A key is a hash and only narrows: a reader joins the live row and runs the
 * matcher on it.
 * `knowledge_waiting` is described in `knowledge-waiting.ts`; an unreadable `appliesTo` leaves it without patterns.
 */
import type { DatabaseSync } from "node:sqlite";
import { decode } from "@work-intelligence/core";
import { appliesToEntryKeys } from "../applies-to-keys.js";
import { MAX_STORED_APPLIES_TO_JSON_BYTES } from "../applies-to-match.js";
import { throughIndex } from "../database-schema.js";
import { prepared, rebound } from "../prepared-statements.js";
import { WAITING_FACTS_SQL, waitingRow, type WaitingFacts } from "./knowledge-waiting.js";
import { skipReasonOf, type Derived, type SkipReason } from "./projector.js";
import { CELLS } from "../stored-cells.js";

function storedEntries(text: string): readonly string[] | SkipReason {
  const read = decode(CELLS.knowledge.applies_to_json, text);
  if (read.kind === "value") return read.value;
  return skipReasonOf(text);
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
  const keys = new Set(entries.flatMap(appliesToEntryKeys));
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
