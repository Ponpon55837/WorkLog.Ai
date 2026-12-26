/*
 * The path-scope projection (#612, #659): `knowledge_applies` holds the keys of each Knowledge's stored `appliesTo`
 * (`applies-to-keys.ts`), whatever its status. A Knowledge's rows are a function of its own row, so a renamed or moved
 * project changes none. A key is a hash and only narrows: a reader joins the live row and runs the matcher on it.
 */
import type { DatabaseSync } from "node:sqlite";
import { appliesToEntryKeys } from "../applies-to-keys.js";
import { MAX_STORED_APPLIES_TO_JSON_BYTES } from "../applies-to-match.js";
import type { Derived, EntityRef, ProjectionDefinition, SkipReason } from "./projector.js";

function storedEntries(text: string): readonly unknown[] | SkipReason {
  try {
    const list: unknown = JSON.parse(text);
    return Array.isArray(list) ? list : list === null ? "json_null" : "invalid_json";
  } catch {
    return "invalid_json";
  }
}

function derive(db: DatabaseSync, { id }: EntityRef): Derived {
  const row = db
    .prepare(
      `SELECT project_id, CASE WHEN octet_length(applies_to_json) <= ? THEN applies_to_json END AS entries
       FROM knowledge WHERE id = ?`,
    )
    .get(MAX_STORED_APPLIES_TO_JSON_BYTES, id) as { project_id: string; entries: string | null } | undefined;
  if (!row) return { rows: { knowledge_applies: [] } };
  const entries = row.entries === null ? "oversized" : storedEntries(row.entries);
  if (typeof entries === "string") {
    return { rows: { knowledge_applies: [] }, skips: [{ reason: entries, projectId: row.project_id }] };
  }
  const keys = new Set(entries.flatMap((entry) => (typeof entry === "string" ? appliesToEntryKeys(entry) : [])));
  return {
    rows: {
      knowledge_applies: [...keys].map((key) => ({ knowledge_id: id, project_id: row.project_id, key_hash: key })),
    },
  };
}

export const KNOWLEDGE_APPLIES: ProjectionDefinition = {
  name: "knowledge_applies",
  version: 1,
  entityTypes: ["knowledge"],
  tables: ["knowledge_applies"],
  aggregates: [],
  sourceKeys: { knowledge: ["knowledge_id"] },
  derive,
  enumerate(db, after, limit) {
    const ids = db
      .prepare("SELECT id FROM knowledge WHERE id > ? ORDER BY id LIMIT ?")
      .all(after ?? "", limit) as unknown as Array<{ id: string }>;
    return {
      owners: ids.map(({ id }) => ({ type: "knowledge", id })),
      next: ids.length === limit ? ids.at(-1)!.id : null,
    };
  },
};
