import type { DatabaseSync } from "node:sqlite";
import { PROJECT_DATA_EXPORT_COLUMNS, type ProjectDataRow } from "@work-intelligence/core";
import { readAsStored } from "./outstanding-item-membership.js";
import { SESSION_UNCOMPARED_COLUMNS, versionRank } from "./version-rank.js";

/** What another computer compares of a Session: every exported column less the version time and what no import compares. */
const CONTENT_COLUMNS = PROJECT_DATA_EXPORT_COLUMNS.sessions.filter(
  (column) => column !== "content_updated_at" && !(SESSION_UNCOMPARED_COLUMNS as readonly string[]).includes(column),
);

const LAST_INSTANT = Date.parse("9999-12-31T23:59:59.999Z");

/**
 * A content time at the last instant that can be written has no successor (only a file can bring one), so the edit is
 * refused and nothing is written.
 */
export class SessionContentTimeError extends Error {
  public readonly code = "conflict";

  public constructor() {
    super("這筆工作紀錄的內容時間已經是可記錄的最後一刻（來自匯入的檔案），無法再修改；沒有保存任何內容。");
    this.name = "SessionContentTimeError";
  }
}

/** What decision rows add to a Session's content: which row, where, its words, its source and whether it left the list. */
function decisionContent(rows: readonly ProjectDataRow[]): string {
  return JSON.stringify(
    rows
      .map((row) => [String(row.id), row.position, row.text, row.origin, (row.retired_at ?? null) !== null])
      .sort((left, right) => (left[0]! < right[0]! ? -1 : 1)),
  );
}

const storedDecisions = (db: DatabaseSync, sessionId: string) =>
  db
    .prepare("SELECT id, position, text, origin, retired_at FROM session_decisions WHERE session_id = ?")
    .all(sessionId) as ProjectDataRow[];

/** Decision rows as today's masking rules read them, so rows stored before a rule compare with rows a file brings. */
const readToday = (rows: readonly ProjectDataRow[]) =>
  readAsStored(
    rows.map((row) => ({ ...row, id: String(row.id), position: Number(row.position), text: String(row.text) })),
    (row: ProjectDataRow) => (row.retired_at ?? null) === null,
  );

/** Whether the decision rows of a Session stored here say what the file's rows of it do. */
export function sameDecisions(db: DatabaseSync, sessionId: string, fileRows: readonly ProjectDataRow[]): boolean {
  return decisionContent(readToday(storedDecisions(db, sessionId))) === decisionContent(readToday(fileRows));
}

function readContent(db: DatabaseSync, sessionId: string) {
  const row = db
    .prepare(`SELECT ${CONTENT_COLUMNS.join(", ")}, content_updated_at, updated_at FROM sessions WHERE id = ?`)
    .get(sessionId) as ProjectDataRow | undefined;
  if (!row) return undefined;
  const said = JSON.stringify([
    ...CONTENT_COLUMNS.map((column) => row[column]),
    decisionContent(storedDecisions(db, sessionId)),
  ]);
  return { said, rank: versionRank("sessions", row)! };
}

/**
 * The one writer of `content_updated_at` on a stored Session. Inside the write transaction, call it before the first
 * write and the function it returns after the last: content(row') != content(row) => content_updated_at' =
 * max(at, version(row) + 1 ms), and otherwise the column stays as it is, empty where the time of the content is not known.
 * A transaction counts once, whatever number of fields it writes. O(columns + decisions): two reads by key.
 */
export function holdSessionContent(db: DatabaseSync, sessionId: string): (at: string) => void {
  const held = readContent(db, sessionId);
  return (at) => {
    if (!held || readContent(db, sessionId)?.said === held.said) return;
    const next = Math.max(Date.parse(at), held.rank + 1);
    if (next > LAST_INSTANT) throw new SessionContentTimeError();
    db.prepare("UPDATE sessions SET content_updated_at = ? WHERE id = ?").run(new Date(next).toISOString(), sessionId);
  };
}
