import type { DatabaseSync } from "node:sqlite";
import { expect } from "vitest";

type Row = Record<string, string | number | null>;

/** `open_sessions` holds exactly the live Sessions with an open record of the kind, each at its Session's own place. */
export function expectOpenSessions(db: DatabaseSync, label: string): number {
  const all = (sql: string) => db.prepare(sql).all() as Row[];
  const place = (row: Row) => [row.project_id, row.completed_at, row.walk_seq].join("|");
  const live = new Map(all("SELECT * FROM sessions WHERE voided_at IS NULL").map((row) => [row.id, row]));
  const open = [
    ...all("SELECT * FROM session_decisions")
      .filter((d) => d.origin === "agent_autonomous" && d.review_status === "pending" && d.retired_at === null)
      .map((d) => ["decision", d.session_id] as const),
    ...all("SELECT * FROM outstanding_items")
      .filter((item) => item.status === "pending")
      .map((item) => ["outstanding", item.source_session_id] as const),
  ].flatMap(([kind, id]) => (live.has(id!) ? [`${kind}|${id}|${place(live.get(id!)!)}`] : []));
  const kept = all("SELECT * FROM open_sessions").map((row) => `${row.kind}|${row.session_id}|${place(row)}`);
  expect(kept.sort(), `${label}: open_sessions`).toEqual([...new Set(open)].sort());
  return kept.length;
}
