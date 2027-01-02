import type { DatabaseSync } from "node:sqlite";
import { PROJECT_DATA_EXPORT_COLUMNS, VERSION_COLUMN, type ProjectDataRow } from "@work-intelligence/core";
import { countContentChanged } from "./finalize-drawings.js";
import { RefusalError } from "./refusal-error.js";
import { storedSessionParts } from "./session-content.js";
import { SESSION_UNCOMPARED_COLUMNS, versionRank } from "./version-rank.js";

/** What another computer compares of a Session: every exported column less its versions and what no import compares. */
const CONTENT_COLUMNS = PROJECT_DATA_EXPORT_COLUMNS.sessions.filter(
  (column) => !["content_updated_at", VERSION_COLUMN, ...SESSION_UNCOMPARED_COLUMNS].includes(column),
);

const LAST_INSTANT = Date.parse("9999-12-31T23:59:59.999Z");

/**
 * A content time at the last instant that can be written has no successor (only a file can bring one), so the edit is
 * refused and nothing is written. @internal test-only
 */
export class SessionContentTimeError extends RefusalError {
  public constructor() {
    super("conflict", "這筆工作紀錄的內容時間已經是可記錄的最後一刻（來自匯入的檔案），無法再修改；沒有保存任何內容。");
    this.name = "SessionContentTimeError";
  }
}

function readContent(db: DatabaseSync, sessionId: string) {
  const row = db
    .prepare(`SELECT ${CONTENT_COLUMNS.join(", ")}, content_updated_at, updated_at, vv FROM sessions WHERE id = ?`)
    .get(sessionId) as ProjectDataRow | undefined;
  if (!row) return undefined;
  const said = JSON.stringify([
    ...CONTENT_COLUMNS.map((column) => row[column]),
    storedSessionParts(db, sessionId, row),
  ]);
  return { said, vv: row.vv!, rank: versionRank("sessions", row)! };
}

/**
 * The one writer of `content_updated_at` on a stored Session. Inside the write transaction, call it before the first
 * write and the function it returns after the last: content(row') != content(row) => content_updated_at' =
 * max(at, version(row) + 1 ms), and otherwise the column stays as it is, empty where the time of the content is not known.
 * A transaction counts once, whatever number of fields it writes: here too, as the decisions and the drawings the Session
 * was finalized with are part of its content, and no trigger of its own row sees them. O(columns + decisions + drawings):
 * reads by key.
 */
export function holdSessionContent(db: DatabaseSync, sessionId: string): (at: string) => void {
  const held = readContent(db, sessionId);
  return (at) => {
    const now = held && readContent(db, sessionId);
    if (!now || now.said === held.said) return;
    countContentChanged(db, sessionId, held.vv);
    const next = Math.max(Date.parse(at), held.rank + 1);
    if (next > LAST_INSTANT) throw new SessionContentTimeError();
    db.prepare("UPDATE sessions SET content_updated_at = ? WHERE id = ?").run(new Date(next).toISOString(), sessionId);
  };
}
