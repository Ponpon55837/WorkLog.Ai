import { describe, expect, it } from "vitest";
import { candidateColumns } from "../../packages/storage/src/knowledge-candidates.js";
import { SESSION_PART_SQL } from "../../packages/storage/src/query/session-parts.js";
import { decisionColumns } from "../../packages/storage/src/session-decision-service.js";
import {
  diagramColumns,
  eventColumns,
  evidenceColumns,
  snapshotColumns,
  verificationUpdateColumns,
  voidAuditColumns,
} from "../../packages/storage/src/session-record-codecs.js";
import { fixture } from "../helpers/repro-fixture.js";

/** Each select list, and the columns of its table no answer shows: a column of neither is one a mapper would miss. */
const READS: Array<[table: string, columns: (alias: string) => string, unread: string[]]> = [
  ["work_events", eventColumns, ["origin"]],
  ["raw_snapshots", snapshotColumns, []],
  ["evidence", evidenceColumns, ["state_changed_at", "vv", "walk_seq"]],
  // What is left of a decision is told as what became of it (`listedDecisionColumns`).
  ["session_decisions", decisionColumns, ["left_json", "vv"]],
  ["session_diagrams", diagramColumns, ["idempotency_key", "state_changed_at", "vv"]],
  ["session_verification_updates", verificationUpdateColumns, ["session_id"]],
  ["void_audit", voidAuditColumns, ["project_id", "session_id"]],
  ["knowledge_candidates", candidateColumns, ["vv", "walk_seq"]],
];

describe("a read names the columns it shows", () => {
  it.each(READS)("%s: every column is read or known not to be shown", (table, columns, unread) => {
    const { db } = fixture();
    const stored = db.prepare("SELECT name FROM pragma_table_info(?)").all(table) as Array<{ name: string }>;
    const named = columns("t").split(", ");
    expect([...named, ...unread.map((name) => `t.${name}`)].sort()).toEqual(
      stored.map(({ name }) => `t.${name}`).sort(),
    );
  });

  it("no list of a Session's detail reads a whole row", () => {
    for (const [part, sql] of Object.entries(SESSION_PART_SQL)) expect(sql, part).not.toMatch(/(?:SELECT |\.)\*/);
  });
});
