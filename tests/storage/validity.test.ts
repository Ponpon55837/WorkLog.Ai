import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  GROUP_STANDS_SQL,
  LIVE_DECISION_SQL,
  LIVE_FEEDBACK_SQL,
  LIVE_LINK_SQL,
  SESSION_STANDS_SQL,
  SOURCE_ADMITS_SQL,
  SOURCE_STATE_SQL,
  STARTED_BEFORE_SQL,
  effectiveStart,
  groupStands,
  isLiveDecision,
  isLiveLink,
  sessionStands,
  sourceStateOf,
} from "../../packages/storage/src/query/validity.js";
import { sourceBlocksKnowledge } from "../../packages/storage/src/knowledge-candidates.js";
import { verificationState } from "../../packages/storage/src/session-verification.js";
import { readVerification } from "../../packages/storage/src/stored-json.js";

const STATES = [null, "", "2026-10-01T00:00:00.000Z", 0] as const;

const DEFINITIONS = [
  {
    column: "retired_at",
    sql: LIVE_DECISION_SQL,
    live: (value: unknown) => isLiveDecision({ retired_at: value as never }),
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

describe("a Session something rests on", () => {
  const VOIDED = [null, "2026-10-01T00:00:00.000Z"];
  const VERIFICATIONS = [
    null,
    "not json",
    '{"status":"failed"}',
    '{"status":"failed","gaps":["left out"]}',
    '{"status":"passed"}',
    '{"status":"passed","gaps":["left out"]}',
    '{"status":"not_run"}',
    '{"status":"retired"}',
  ];
  /** The recorded status, a pass with gaps being one that passed. */
  const recordedIn = (json: string | null) => {
    const state = verificationState(readVerification(json));
    return state === "partial" ? "passed" : state;
  };
  const stored = VOIDED.flatMap((voided_at) =>
    VERIFICATIONS.map((verification_json) => ({ voided_at, verification_json })),
  );

  it("has the same standing and state in SQL and in memory, also where it is no longer stored", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, voided_at TEXT, verification_json TEXT);
        CREATE TABLE claims (id INTEGER PRIMARY KEY, session_id TEXT)`);
      const session = db.prepare("INSERT INTO sessions VALUES (?, ?, ?)");
      const claim = db.prepare("INSERT INTO claims VALUES (?, ?)");
      stored.forEach((row, index) => {
        session.run(`s${index}`, row.voided_at, row.verification_json);
        claim.run(index, `s${index}`);
      });
      claim.run(stored.length, "deleted");
      const rows = db
        .prepare(
          `SELECT ${SESSION_STANDS_SQL("s")} AS stands, ${SOURCE_STATE_SQL("s")} AS state
           FROM claims c LEFT JOIN sessions s ON s.id = c.session_id ORDER BY c.id`,
        )
        .all() as Array<{ stands: number; state: string | null }>;
      expect(rows).toEqual(
        [...stored, undefined].map((row) => ({
          stands: Number(sessionStands(row)),
          state:
            sourceStateOf(
              row && {
                ...row,
                verificationStatus: recordedIn(row.verification_json),
              },
            ) ?? null,
        })),
      );
      expect(rows.at(-1)).toEqual({ stands: 0, state: "voided" });
      expect(rows[0]).toEqual({ stands: 1, state: null });
      expect(rows[2]).toEqual({ stands: 1, state: "verification_failed" });
      expect(rows[VERIFICATIONS.length + 2]).toEqual({ stands: 0, state: "voided" });
    } finally {
      db.close();
    }
  });
});

describe("Sessions given as evidence together", () => {
  it("stand in SQL and in memory only while every one of those given still does", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const read = db.prepare(`WITH ground(id, voided_at) AS (SELECT key, value ->> 'voided_at' FROM json_each(?))
        SELECT ${GROUP_STANDS_SQL(`(SELECT COUNT(*) FROM ground WHERE ${SESSION_STANDS_SQL("ground")})`, "given.original")} AS stands
        FROM (SELECT CAST(? AS INTEGER) AS original) given`);
      const live = { voided_at: null };
      const voided = { voided_at: "2026-10-01T00:00:00.000Z" };
      // Every mix of up to ten Sessions, the most a verdict takes, of which `original` were given and the rest deleted.
      for (let original = 0; original <= 10; original += 1)
        for (let standing = 0; standing <= original; standing += 1)
          for (let gone = 0; gone <= original - standing; gone += 1) {
            const stored = [
              ...Array.from({ length: standing }, () => live),
              ...Array.from({ length: original - standing - gone }, () => voided),
            ];
            const inSql = (read.get(JSON.stringify(stored), original) as { stands: number }).stands === 1;
            expect(inSql, `${standing} of ${original}, ${gone} deleted`).toBe(groupStands(stored, original));
            expect(inSql).toBe(original > 0 && standing === original);
          }
    } finally {
      db.close();
    }
  });
});

describe("a valid report", () => {
  it("is one that is not withdrawn and whose Session is stored and not voided; a person's needs no Session", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE reports (id TEXT, session_id TEXT, reversed_at TEXT)");
      db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, voided_at TEXT)");
      db.exec("INSERT INTO sessions VALUES ('live', NULL), ('voided', '2031-01-01T00:00:00.000Z')");
      db.exec(`INSERT INTO reports VALUES ('person', NULL, NULL), ('withdrawn-person', NULL, '2031-01-01T00:00:00.000Z'),
        ('live', 'live', NULL), ('voided', 'voided', NULL), ('gone', 'deleted', NULL),
        ('withdrawn', 'live', '2031-01-01T00:00:00.000Z')`);
      expect(db.prepare(`SELECT id FROM reports r WHERE ${LIVE_FEEDBACK_SQL("r")} ORDER BY id`).all()).toEqual([
        { id: "live" },
        { id: "person" },
      ]);
    } finally {
      db.close();
    }
  });
});

describe("the source of a candidate", () => {
  it("admits it where the write of Knowledge from that source is not blocked", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, project_id TEXT, voided_at TEXT)");
      db.exec(`INSERT INTO sessions VALUES ('live', 'p', NULL), ('voided', 'p', '2031-01-01T00:00:00.000Z'),
        ('elsewhere', 'q', NULL)`);
      const admits = db.prepare(
        `SELECT ${SOURCE_ADMITS_SQL("c")} AS admits FROM (SELECT 'p' AS project_id, ? AS session_id) c`,
      );
      const answers = [null, "live", "voided", "elsewhere", "deleted"].map((sessionId) => {
        const inSql = (admits.get(sessionId) as { admits: number }).admits === 1;
        expect(inSql, String(sessionId)).toBe(!sourceBlocksKnowledge(db, "p", sessionId ?? undefined));
        return inSql;
      });
      expect(answers).toEqual([true, true, false, false, false]);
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
    expect(starts.map((started) => effectiveStart({ started_at: started, completed_at: completed }))).toEqual([
      completed,
      "2031-03-10T11:59:59.999Z",
      completed,
      completed,
      completed,
    ]);
    // Every bound around each start and the completion, so each side of every comparison is taken.
    const bounds = [
      "2031-03-10T11:59:59.998Z",
      "2031-03-10T11:59:59.999Z",
      completed,
      "2031-03-10T12:00:00.001Z",
      "2031-03-10T12:00:00.002Z",
      "2031-03-12T09:00:00.000Z",
      "2031-03-12T09:00:00.001Z",
    ];
    const db = new DatabaseSync(":memory:");
    try {
      const read = db.prepare(
        `SELECT ${STARTED_BEFORE_SQL("s")} IS 1 AS before FROM (SELECT ? AS started_at, ? AS completed_at) s`,
      );
      for (const started of starts)
        for (const bound of bounds) {
          const inSql = (read.get(bound, bound, started, completed) as { before: number }).before === 1;
          expect(inSql, `${started} before ${bound}`).toBe(
            effectiveStart({ started_at: started, completed_at: completed }) < bound,
          );
        }
    } finally {
      db.close();
    }
  });
});
