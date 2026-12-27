// What the graph's first page must count, from the rows alone.
import type { DatabaseSync } from "node:sqlite";
import { all } from "./projector-toy.js";

const text = (value: unknown): string =>
  value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value);

function listOf(json: unknown): unknown[] {
  try {
    const list: unknown = JSON.parse(text(json));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** Counted here, in JavaScript, from the rows alone: no product function and no JSON function of SQLite. */
export function totalsOfFacts(db: DatabaseSync) {
  const ids = (sql: string) => new Set(all<{ id: string }>(db, sql).map((row) => row.id));
  const tracked = ids("SELECT id FROM projects WHERE status = 'tracked'");
  const live = all<{ id: string; project_id: string; files: unknown }>(
    db,
    "SELECT id, project_id, changed_files_json AS files FROM sessions WHERE voided_at IS NULL",
  ).filter((session) => tracked.has(session.project_id));
  const sessions = new Set(live.map((session) => session.id));
  const entries = live.flatMap((session) =>
    listOf(session.files).map((name) => JSON.stringify([session.project_id, name])),
  );
  const knowledge = all<{ project_id: string }>(db, "SELECT project_id FROM knowledge WHERE status = 'active'").filter(
    (row) => tracked.has(row.project_id),
  ).length;
  const evidence = all<{ session_id: string }>(db, "SELECT session_id FROM evidence WHERE voided_at IS NULL").filter(
    (row) => sessions.has(row.session_id),
  ).length;
  const links = all<{ a: string; b: string }>(
    db,
    "SELECT session_id AS a, related_session_id AS b FROM session_links WHERE removed_at IS NULL",
  ).filter((link) => sessions.has(link.a) && sessions.has(link.b)).length;
  const byKind = { project: tracked.size, session: sessions.size, knowledge, evidence, file: new Set(entries).size };
  return {
    totalNodes: Object.values(byKind).reduce((sum, n) => sum + n, 0),
    totalEdges: links + sessions.size + entries.length + knowledge + evidence,
    totalNodesByKind: byKind,
  };
}
