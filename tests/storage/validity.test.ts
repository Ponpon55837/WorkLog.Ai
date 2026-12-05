import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  EFFECTIVE_START_SQL,
  LIVE_DECISION_SQL,
  LIVE_FEEDBACK_SQL,
  LIVE_LINK_SQL,
  effectiveStart,
  isLiveDecision,
  isLiveFeedback,
  isLiveLink,
} from "../../packages/storage/src/query/validity.js";

const STATES = [null, "", "2026-10-01T00:00:00.000Z", 0] as const;

const DEFINITIONS = [
  {
    column: "retired_at",
    sql: LIVE_DECISION_SQL,
    live: (value: unknown) => isLiveDecision({ retired_at: value as never }),
  },
  {
    column: "reversed_at",
    sql: LIVE_FEEDBACK_SQL,
    live: (value: unknown) => isLiveFeedback({ reversed_at: value as never }),
  },
  { column: "removed_at", sql: LIVE_LINK_SQL, live: (value: unknown) => isLiveLink({ removed_at: value as never }) },
] as const;

describe("kept-state definitions", () => {
  it.each(DEFINITIONS)("agree in SQL and in memory for $column", ({ column, sql, live }) => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`CREATE TABLE rows (id INTEGER PRIMARY KEY, ${column})`);
      const insert = db.prepare(`INSERT INTO rows (id, ${column}) VALUES (?, ?)`);
      STATES.forEach((state, index) => insert.run(index, state));
      const liveIds = (
        db.prepare(`SELECT id FROM rows r WHERE ${sql("r")} ORDER BY id`).all() as Array<{ id: number }>
      ).map((row) => row.id);
      expect(liveIds).toEqual(STATES.flatMap((state, index) => (live(state) ? [index] : [])));
      expect(live(undefined)).toBe(true);
    } finally {
      db.close();
    }
  });
});

describe("the effective start (review F3b C1)", () => {
  it("agrees in SQL and in memory: the stored start only when it is before the completion", () => {
    const completed = "2031-03-10T12:00:00.000Z";
    const starts = [
      null,
      "2031-03-10T11:59:59.999Z",
      completed,
      "2031-03-10T12:00:00.001Z",
      "2031-03-12T09:00:00.000Z",
    ];
    const db = new DatabaseSync(":memory:");
    try {
      const read = db.prepare(
        `SELECT ${EFFECTIVE_START_SQL("s")} AS at FROM (SELECT ? AS started_at, ? AS completed_at) s`,
      );
      const inSql = starts.map((started) => (read.get(started, completed) as { at: string }).at);
      expect(inSql).toEqual(starts.map((started) => effectiveStart({ started_at: started, completed_at: completed })));
      expect(inSql).toEqual(["2031-03-10T12:00:00.000Z", "2031-03-10T11:59:59.999Z", completed, completed, completed]);
    } finally {
      db.close();
    }
  });
});
