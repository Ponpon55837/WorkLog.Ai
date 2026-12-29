/*
 * What a hit shows of its record beside the match, read for all hits of an answer at once: one statement per type of
 * record, one seek per hit in it.
 */
import type { DatabaseSync } from "node:sqlite";
import type { KnowledgeKind } from "@work-intelligence/core";
import { prepared } from "./prepared-statements.js";
import { byIdList, idListJson, PROJECT_NAME_SQL } from "./query/single-candidate.js";
import type { DocType } from "./search-documents.js";

export interface HitHeader {
  readonly title: string;
  readonly project_name: string | null;
  /** Of a Knowledge record, null for a Session. */
  readonly kind: KnowledgeKind | null;
  /** The Session a Knowledge record was written from. */
  readonly session_id: string | null;
}

export type HitHeaders = Readonly<Record<DocType, ReadonlyMap<string, HitHeader>>>;

const HEADER_SQL: Record<DocType, string> = {
  session: `SELECT s.id, s.title, ${PROJECT_NAME_SQL("s")} AS project_name, NULL AS kind, NULL AS session_id
    FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`,
  knowledge: `SELECT k.id, k.title, ${PROJECT_NAME_SQL("k")} AS project_name, k.kind, k.session_id
    FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value`,
};

export function readHitHeaders(
  db: DatabaseSync,
  records: ReadonlyArray<{ readonly type: DocType; readonly id: string }>,
): HitHeaders {
  const read = (type: DocType): Map<string, HitHeader> => {
    const ids = records.filter((record) => record.type === type).map(({ id }) => id);
    if (ids.length === 0) return new Map();
    const rows = prepared(db, HEADER_SQL[type]).all(idListJson(ids)) as unknown as Array<HitHeader & { id: string }>;
    return new Map(rows.map((row) => [row.id, row]));
  };
  return { session: read("session"), knowledge: read("knowledge") };
}
