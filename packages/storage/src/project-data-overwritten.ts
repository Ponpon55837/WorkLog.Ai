import type { DatabaseSync } from "node:sqlite";
import type { KnowledgeRecord, ProjectDataRow, VerificationSummary } from "@work-intelligence/core";
import type { NamedReadIndex } from "./database-schema.js";
import { insertKnowledgeAuditRow, KNOWLEDGE_BY_IDS_SQL, knowledgeChange } from "./knowledge-service.js";
import { importedForm } from "./project-data-stored-lists.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import { redactStoredValue } from "./secret-redaction.js";
import { EVIDENCE_SUMMARY_FIELD, insertEvent, serverFact } from "./server-facts.js";
import { toKnowledge, withKnowledgeDefaults, type KnowledgeRow } from "./session-record-codecs.js";
import { insertVerificationUpdate } from "./session-record-service.js";
import { parseJson } from "./stored-json.js";
import { redactStoredCopy, storedShape } from "./stored-json-shapes.js";

type NotedTable = "sessions" | "evidence";

/** The rows an import is about to update, as they stand before it. */
interface RowsBefore {
  sessions: ReadonlyMap<string, ProjectDataRow>;
  evidence: ReadonlyMap<string, ProjectDataRow>;
  knowledge: ReadonlyMap<string, KnowledgeRow>;
}

/** A row before and after the import, both as an import stores them. */
interface Replaced {
  was: ProjectDataRow;
  is: ProjectDataRow;
}

/** A value whose history is a note of its Session. */
interface NotedValue {
  field: string;
  columns: readonly string[];
  summary: string;
  details: (replaced: Replaced) => Record<string, unknown>;
  /** What two notes that keep the same value agree on. */
  kept: (details: Record<string, unknown>) => unknown;
}

const READ: Record<NotedTable, { index: NamedReadIndex; columns: string }> = {
  sessions: {
    index: "sqlite_autoindex_sessions_1",
    columns:
      "r.id, r.id AS session_id, r.title, r.completed_at, r.started_at, r.commit_sha, r.git_branch, r.checkout, r.verification_json",
  },
  evidence: { index: "sqlite_autoindex_evidence_1", columns: "r.id, r.session_id, r.summary, r.void_reason" },
};

const previousOnly = (details: Record<string, unknown>) => details.previous;

/** The notes are those of a correction made on this computer (`SessionRecordService`), with the import as their source. */
const NOTED_VALUES: Record<NotedTable, readonly NotedValue[]> = {
  sessions: [
    {
      field: "title",
      columns: ["title"],
      summary: "匯入時標題改為檔案的標題；原本的標題保留在此事件。",
      details: ({ was, is }) => ({ previous: was.title, next: is.title }),
      kept: previousOnly,
    },
    {
      field: "completedAt",
      columns: ["completed_at"],
      summary: "匯入時完成時間改為檔案的時間；原本的時間保留在此事件。",
      details: ({ was, is }) => ({ previous: was.completed_at, next: is.completed_at }),
      kept: previousOnly,
    },
    {
      field: "startedAt",
      columns: ["started_at"],
      summary: "匯入時開始時間改為檔案的時間；原本的時間保留在此事件。",
      details: ({ was, is }) => ({ previous: was.started_at, next: is.started_at }),
      kept: previousOnly,
    },
    {
      field: "git",
      columns: ["commit_sha", "git_branch"],
      summary: "匯入時 Git 資訊改為檔案的內容；原本的值保留在此事件。",
      details: ({ was, is }) => ({
        previous: { commitSha: was.commit_sha, branch: was.git_branch, checkout: was.checkout },
        claimed: { commitSha: is.commit_sha, branch: is.git_branch },
      }),
      // Where a commit was seen is each computer's own: the file's note of the same commit and branch keeps the value.
      kept: ({ previous }) => {
        const git = previous as { commitSha?: unknown; branch?: unknown } | null | undefined;
        return [git?.commitSha ?? null, git?.branch ?? null];
      },
    },
  ],
  evidence: [
    {
      field: EVIDENCE_SUMMARY_FIELD,
      columns: ["summary"],
      summary: "匯入時證據摘要改為檔案的內容；原本的摘要保留在此事件。",
      details: ({ was, is }) => ({
        evidenceId: was.id,
        previous: was.summary,
        next: is.summary,
        voidReason: was.void_reason,
      }),
      kept: ({ evidenceId, previous }) => [evidenceId, previous],
    },
  ],
};

const NOTED_FIELDS = JSON.stringify(
  Object.values(NOTED_VALUES)
    .flat()
    .map(({ field }) => field),
);

function readRows(db: DatabaseSync, table: NotedTable, ids: Iterable<string>) {
  const { index, columns } = READ[table];
  return db
    .prepare(`SELECT ${columns} FROM ${byIdList(index, "r")} ON r.id = ids.value`)
    .iterate(idListJson(ids)) as Iterable<ProjectDataRow>;
}

function readKnowledge(db: DatabaseSync, ids: Iterable<string>) {
  return db.prepare(KNOWLEDGE_BY_IDS_SQL).iterate(idListJson(ids)) as Iterable<KnowledgeRow>;
}

const byId = <Row extends { id?: unknown }>(rows: Iterable<Row>): Map<string, Row> => {
  const map = new Map<string, Row>();
  for (const row of rows) map.set(String(row.id), row);
  return map;
};

const differs = ({ was, is }: Replaced, columns: readonly string[]) =>
  columns.some((column) => was[column] !== null && was[column] !== is[column]);

/** The rows whose value in `columns` was replaced; text that only today's masking rules change was not. */
function replacedRows(db: DatabaseSync, table: NotedTable, before: ReadonlyMap<string, ProjectDataRow>): Replaced[] {
  const columns = [
    ...NOTED_VALUES[table].flatMap((value) => value.columns),
    ...(table === "sessions" ? ["verification_json"] : []),
  ];
  const replaced: Replaced[] = [];
  for (const is of readRows(db, table, before.keys())) {
    const was = before.get(String(is.id))!;
    if (!differs({ was, is }, columns)) continue;
    const pair = { was: importedForm(table, was).row, is };
    if (differs(pair, columns)) replaced.push(pair);
  }
  return replaced;
}

function noteKey(sessionId: unknown, value: NotedValue, details: Record<string, unknown>): string {
  return JSON.stringify([sessionId, value.field, value.kept(details)]);
}

/** The values the notes of these Sessions keep; what an Agent said of itself is no history of the record. */
function keptInNotes(db: DatabaseSync, sessionIds: Iterable<string>): Set<string> {
  const values = new Map([...NOTED_VALUES.sessions, ...NOTED_VALUES.evidence].map((value) => [value.field, value]));
  const kept = new Set<string>();
  const notes = db
    .prepare(
      `SELECT e.session_id, e.details_json FROM ${byIdList("idx_events_session_occurred", "e")} ON e.session_id = ids.value
       WHERE e.origin IS NOT NULL AND json_valid(e.details_json)
         AND json_extract(e.details_json, '$.field') IN (SELECT value FROM json_each(?))`,
    )
    .iterate(idListJson(sessionIds), NOTED_FIELDS) as Iterable<{ session_id: string; details_json: string }>;
  for (const note of notes) {
    const details = JSON.parse(note.details_json) as Record<string, unknown>;
    kept.add(noteKey(note.session_id, values.get(String(details.field))!, details));
  }
  return kept;
}

function keepInNotes(db: DatabaseSync, table: NotedTable, replaced: readonly Replaced[], at: string): void {
  const kept = keptInNotes(
    db,
    replaced.map(({ was }) => String(was.session_id)),
  );
  for (const pair of replaced) {
    for (const value of NOTED_VALUES[table]) {
      if (!differs(pair, value.columns)) continue;
      const details = redactStoredValue(
        { field: value.field, ...value.details(pair), source: "import" } as Record<string, unknown>,
        storedShape("work_events", "details_json"),
      ).value;
      if (kept.has(noteKey(pair.was.session_id, value, details))) continue;
      insertEvent(
        db,
        String(pair.was.session_id),
        serverFact({ type: "note", summary: value.summary, details, occurredAt: at }),
        at,
      );
    }
  }
}

/** An import is made by the user on this computer, so its change of a verification has the source `web`. */
function keepVerifications(db: DatabaseSync, replaced: readonly Replaced[], at: string): void {
  const changed = replaced.filter((pair) => differs(pair, ["verification_json"]));
  const key = (sessionId: unknown, previous: unknown) => JSON.stringify([sessionId, previous]);
  const updates = db
    .prepare(
      `SELECT u.session_id, u.previous_json FROM ${byIdList("idx_session_verification_updates_session", "u")}
       ON u.session_id = ids.value WHERE u.previous_json IS NOT NULL`,
    )
    .iterate(idListJson(changed.map(({ was }) => String(was.id)))) as Iterable<ProjectDataRow>;
  const kept = new Set<string>();
  for (const update of updates) kept.add(key(update.session_id, update.previous_json));
  for (const { was, is } of changed) {
    if (kept.has(key(was.id, was.verification_json))) continue;
    const [previous, resulting] = [was, is].map((row) =>
      parseJson<VerificationSummary | undefined>(row.verification_json as string | null, undefined),
    );
    if (previous && resulting) insertVerificationUpdate(db, String(was.id), "web", previous, resulting, at);
  }
}

const sameContent = (left: KnowledgeRecord, right: KnowledgeRecord) =>
  knowledgeChange(left, right).changedFields.length === 0;

/** The item as its history holds it. */
const masked = (row: KnowledgeRow) => redactStoredCopy("knowledge_audit", "before_json", toKnowledge(row)).value;

/** The earlier contents the history of these items keeps. */
function keptKnowledge(db: DatabaseSync, ids: Iterable<string>): Map<string, KnowledgeRecord[]> {
  const kept = new Map<string, KnowledgeRecord[]>();
  const audits = db
    .prepare(
      `SELECT a.knowledge_id, a.before_json FROM ${byIdList("idx_knowledge_audit_knowledge_occurred", "a")}
       ON a.knowledge_id = ids.value WHERE a.before_json IS NOT NULL`,
    )
    .iterate(idListJson(ids)) as Iterable<{ knowledge_id: string; before_json: string }>;
  for (const audit of audits) {
    const before = parseJson<KnowledgeRecord | null>(audit.before_json, null);
    if (before === null) continue;
    const list = kept.get(audit.knowledge_id);
    if (list) list.push(withKnowledgeDefaults(before));
    else kept.set(audit.knowledge_id, [withKnowledgeDefaults(before)]);
  }
  return kept;
}

function keepKnowledge(db: DatabaseSync, before: ReadonlyMap<string, KnowledgeRow>, at: string): void {
  const replaced: Array<{ was: KnowledgeRecord; is: KnowledgeRecord }> = [];
  for (const row of readKnowledge(db, before.keys())) {
    const stored = before.get(row.id)!;
    if (sameContent(toKnowledge(stored), toKnowledge(row))) continue;
    const [was, is] = [masked(stored), masked(row)];
    if (!sameContent(was, is)) replaced.push({ was, is });
  }
  const kept = keptKnowledge(
    db,
    replaced.map(({ was }) => was.id),
  );
  for (const { was, is } of replaced) {
    if (kept.get(was.id)?.some((earlier) => sameContent(earlier, was))) continue;
    insertKnowledgeAuditRow(db, { knowledge: is, before: was, ...knowledgeChange(was, is), occurredAt: at });
  }
}

/** The rows an import updates, read before its first write. */
export function readRowsBefore(
  db: DatabaseSync,
  updated: (table: NotedTable | "knowledge") => Iterable<string>,
): RowsBefore {
  return {
    sessions: byId(readRows(db, "sessions", updated("sessions"))),
    evidence: byId(readRows(db, "evidence", updated("evidence"))),
    knowledge: byId(readKnowledge(db, updated("knowledge"))),
  };
}

/**
 * Keeps what an import replaced in the history the product already has of that value, in the transaction of the import
 * and once the file's own history rows are in. With H that history, and old and new the row before and after:
 *
 *   H' = H ∪ { (field, old) : old ≠ NULL ∧ old ≠ new ∧ (field, old) ∉ H }
 *
 * O(replaced rows + their history rows); a row the import leaves as it was adds nothing.
 */
export function keepOverwritten(db: DatabaseSync, before: RowsBefore, at: string): void {
  const sessions = replacedRows(db, "sessions", before.sessions);
  keepInNotes(db, "sessions", sessions, at);
  keepInNotes(db, "evidence", replacedRows(db, "evidence", before.evidence), at);
  keepVerifications(db, sessions, at);
  keepKnowledge(db, before.knowledge, at);
}
