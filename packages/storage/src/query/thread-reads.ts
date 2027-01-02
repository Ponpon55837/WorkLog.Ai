import type { DatabaseSync } from "node:sqlite";
import { prepared } from "../prepared-statements.js";
import { LIVE_DECISION_SQL } from "./validity.js";
import { byIdList, PROJECT_COLUMN_SQL, idListJson } from "./single-candidate.js";
import { shownGaps, type StoredVerificationState } from "../session-verification.js";
import { storedCaseSql } from "../stored-cell-sql.js";
import { CELLS } from "../stored-cells.js";
import { rowVerificationSql } from "./session-index-sql.js";

/** A Session as a thread's walk holds it, with its project as it is now. */
export interface ThreadSessionRow {
  id: string;
  walk_seq: number;
  title: string;
  completed_at: string;
  voided_at: string | null;
  project_id: string;
  project_name: string;
  project_status: string;
}

/** What a thread shows of its members and the list does not need for the walk itself. */
export interface ThreadMemberFacts {
  /** The verification a screen shows: `partial` is `passed` with gaps. */
  verification: Map<string, StoredVerificationState>;
  /** What the latest member left unverified; empty where it was not asked for. */
  latestGaps: string[];
  checkout: Map<string, string>;
  openItems: Map<string, Array<{ position: number; text: string }>>;
  pendingDecisions: Map<string, Array<{ position: number; text: string }>>;
  rejectedDecisions: Map<string, number>;
  knowledge: Map<string, number>;
}

/** The columns of a `ThreadSessionRow`, of the Session `s`. */
export const THREAD_SESSION_SQL = `s.id, s.walk_seq, s.title, s.completed_at, s.voided_at, s.project_id,
  ${PROJECT_COLUMN_SQL("s", "name")} AS project_name, ${PROJECT_COLUMN_SQL("s", "status")} AS project_status`;

export function readThreadSessions(
  db: DatabaseSync,
  sessionIds: readonly string[],
): IterableIterator<ThreadSessionRow> {
  return db
    .prepare(`SELECT ${THREAD_SESSION_SQL} FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`)
    .iterate(idListJson(sessionIds)) as IterableIterator<ThreadSessionRow>;
}

function grouped(
  rows: Array<{ session_id: string; position: number; text: string }>,
): Map<string, Array<{ position: number; text: string }>> {
  const groups = new Map<string, Array<{ position: number; text: string }>>();
  for (const row of rows) {
    const group = groups.get(row.session_id);
    if (group) group.push(row);
    else groups.set(row.session_id, [row]);
  }
  return groups;
}

/** The gaps of a Session's verification as the text of their list, NULL where it names none or nobody can read it. */
const GAPS_SQL = storedCaseSql("s.verification_json", CELLS.sessions.verification_json, {
  value: "json_extract(s.verification_json, '$.gaps')",
  absent: "NULL",
  unreadable: "NULL",
});

/** One statement per kind of fact, each driven by the members' ids: no query per member. */
export function readThreadMemberFacts(
  db: DatabaseSync,
  sessionIds: readonly string[],
  latestId: string | undefined,
): ThreadMemberFacts {
  const list = idListJson(sessionIds);
  const gaps = latestId === undefined ? "" : `, CASE WHEN s.id = ? THEN ${GAPS_SQL} END AS gaps`;
  const sessions = prepared(
    db,
    `SELECT s.id, ${rowVerificationSql("s.verification_json")} AS status, s.checkout${gaps}
       FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`,
  ).all(...(latestId === undefined ? [] : [latestId]), list) as Array<{
    id: string;
    status: StoredVerificationState;
    checkout: string | null;
    gaps?: string | null;
  }>;
  const items = db
    .prepare(
      `SELECT i.source_session_id AS session_id, i.position, i.text
       FROM ${byIdList("idx_outstanding_items_session", "i")} ON i.source_session_id = ids.value
       WHERE i.status = 'pending'`,
    )
    .all(list) as Array<{ session_id: string; position: number; text: string }>;
  const decisions = db
    .prepare(
      `SELECT d.session_id, d.position, d.text, d.origin, d.review_status
       FROM ${byIdList("idx_session_decisions_session_position", "d")} ON d.session_id = ids.value
       WHERE d.review_status IN ('pending', 'rejected') AND ${LIVE_DECISION_SQL("d")}`,
    )
    .all(list) as Array<{
    session_id: string;
    position: number;
    text: string;
    origin: string;
    review_status: string;
  }>;
  const knowledge = db
    .prepare(
      `SELECT k.session_id, COUNT(*) AS count
       FROM ${byIdList("idx_knowledge_session_active", "k")} ON k.session_id = ids.value
       WHERE k.status = 'active' GROUP BY k.session_id`,
    )
    .all(list) as Array<{ session_id: string; count: number }>;
  const rejected = new Map<string, number>();
  for (const row of decisions) {
    if (row.review_status === "rejected") rejected.set(row.session_id, (rejected.get(row.session_id) ?? 0) + 1);
  }
  return {
    verification: new Map(sessions.map((row) => [row.id, row.status])),
    latestGaps: sessions.flatMap(({ gaps: texts }) =>
      texts ? shownGaps({ gaps: JSON.parse(texts) as string[] }) : [],
    ),
    checkout: new Map(sessions.flatMap((row) => (row.checkout === null ? [] : [[row.id, row.checkout]]))),
    openItems: grouped(items),
    pendingDecisions: grouped(
      decisions.filter((row) => row.review_status === "pending" && row.origin === "agent_autonomous"),
    ),
    rejectedDecisions: rejected,
    knowledge: new Map(knowledge.map((row) => [row.session_id, row.count])),
  };
}
