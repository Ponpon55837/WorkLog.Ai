import type { DatabaseSync } from "node:sqlite";
import {
  decode,
  REPORT_SECTION_KEYS,
  REPORT_SOURCE_SESSION_LIMIT,
  type KnowledgeReview,
  type SessionDeletionImpactResult,
  type SessionVoidImpactResult,
  type SessionVoidItems,
  type SourcedKnowledge,
  type UndeterminedReports,
  type VoidImpactPage,
  type VoidImpactReport,
  type WorkSessionRecord,
} from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { countProposedFrom } from "./knowledge-candidate-pages.js";
import { REPLACED_SQL } from "./knowledge-feedback.js";
import { forkMarks } from "./knowledge-forks.js";
import { APPLIED_ITEMS_SQL, HANGING_ITEMS_SQL } from "./query/closing-event.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import { REPORT_GROUP_COLUMNS, reportGroupUnreplaced, type ReportGroup } from "./report-versions.js";
import { redactText } from "./secret-redaction.js";
import type { SessionAdmission } from "./session-record-service.js";
import { REPORT_BLOCK_COLUMNS } from "./stored-json-shapes.js";
import { CELLS } from "./stored-cells.js";
import { withoutWord } from "./stored-json.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { citesSessionsSql, storedCaseSql } from "./stored-cell-sql.js";

export interface VoidImpactDependencies {
  writeAdmission: (sessionId: string) => SessionAdmission;
  getSessionById: (sessionId: string) => WorkSessionRecord | undefined;
  pagesCitingSessions: (
    projectId: string,
    sessionIds: ReadonlySet<string>,
  ) => { pages: VoidImpactPage[]; unreadable: number };
}

type NamedReportRow = {
  id: string;
  project_id: string | null;
  period: VoidImpactReport["period"];
  range_from: string;
  range_to: string;
  title: string;
};

type ReportRow = ReportGroup & NamedReportRow & { created_at: string; cites: number; unreadable: number };

const VOID_IMPACT_LIST_LIMIT = 50;

const SOURCES = CELLS.report_summaries.source_session_ids_json;
// NOT INDEXED on purpose: in file order the cold read is several times faster than through the project index.
const PROJECT_REPORTS_SQL = `SELECT r.id, r.project_id, r.period, r.range_from, r.range_to, r.calendar_key, r.created_at, r.title,
    ${citesSessionsSql("r.source_session_ids_json", SOURCES)} AS cites,
    ${storedCaseSql("r.source_session_ids_json", SOURCES, { value: "0", absent: "0", unreadable: "1" })} AS unreadable
  FROM report_summaries r NOT INDEXED
  WHERE r.project_id = ? OR r.project_id IS NULL`;

/**
 * The published Knowledge pages and the current, visible reports that cite a Session, and the Knowledge and candidates that came
 * from it, read from the facts in one read transaction. It writes nothing and takes no part in the void.
 */
export function readSessionVoidImpact(
  db: DatabaseSync,
  dependencies: VoidImpactDependencies,
  sessionId: string,
): SessionVoidImpactResult {
  return runReadTransaction(db, () => {
    const admission = dependencies.writeAdmission(sessionId);
    if ("refused" in admission) return admission.refused;
    if (admission.found.voided) {
      return { outcome: "session_void_updated", duplicate: true, session: dependencies.getSessionById(sessionId)! };
    }
    const projectId = admission.found.project.id;
    const { pages, unreadable: unreadablePages } = dependencies.pagesCitingSessions(projectId, new Set([sessionId]));
    const { unreadable: unreadableReports, ...reports } = citingReports(db, projectId, sessionId);
    return {
      outcome: "session_void_impact",
      sessionId,
      pages: { items: pages.slice(0, VOID_IMPACT_LIST_LIMIT), total: pages.length },
      reports,
      ...(unreadablePages + unreadableReports > 0
        ? { unreadable: { pages: unreadablePages, reports: unreadableReports } }
        : {}),
      knowledge: knowledgeFrom(db, sessionId),
      candidates: countProposedFrom(db, sessionId),
      outstandingItems: sessionVoidItems(db, sessionId),
    };
  });
}

/**
 * pending(S) = |{i of S : status(i) = pending}|
 * closed(S)  = |{i not of S : status(i) ≠ pending ∧ (applied(S, i) ∨ hangs(S, i))}| (`closing-event.ts`)
 *
 * An item opened again, or closed by someone else since, is not S's doing any more. Whether S itself is voided is in
 * neither count, so the preview, the void and one sent again say the same.
 */
export function sessionVoidItems(db: DatabaseSync, sessionId: string): SessionVoidItems {
  return db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM ${throughIndex("idx_outstanding_items_session", "own")}
          WHERE own.source_session_id = ? AND own.status = 'pending') AS pending,
         (SELECT COUNT(*) FROM (
            SELECT i.id FROM ${APPLIED_ITEMS_SQL}
              AND i.source_session_id <> e.actor_session_id AND i.status <> 'pending'
            UNION
            SELECT i.id FROM ${HANGING_ITEMS_SQL}
              AND i.source_session_id <> piece.session_id AND i.status <> 'pending')) AS closed`,
    )
    .get(sessionId, sessionId, sessionId) as { pending: number; closed: number };
}

/** The Knowledge that a permanent deletion leaves without its source, and so without a mark that the source is voided. */
export function readSessionDeletionImpact(db: DatabaseSync, sessionId: string): SessionDeletionImpactResult {
  return runReadTransaction(db, () => {
    const held = db.prepare("SELECT 1 FROM sessions WHERE id = ?").get(sessionId);
    if (!held) return { outcome: "not_found", sessionId };
    return { outcome: "session_deletion_impact", sessionId, knowledge: knowledgeFrom(db, sessionId) };
  });
}

/** The active Knowledge a Session is the source of, newest update first, and how many there are. */
function knowledgeFrom(db: DatabaseSync, sessionId: string): SourcedKnowledge {
  const from = `FROM ${throughIndex("idx_knowledge_session_active", "k")} WHERE k.session_id = ? AND k.status = 'active'`;
  const listed = db
    .prepare(
      `SELECT k.id, k.title, ${REPLACED_SQL("k")} AS replaced
       ${from} ORDER BY k.updated_at DESC, k.walk_seq DESC LIMIT ?`,
    )
    .all(sessionId, VOID_IMPACT_LIST_LIMIT) as Array<{ id: string; title: string; replaced: string | null }>;
  const marks = forkMarks(
    db,
    listed.map(({ id }) => id),
  );
  const items = listed.map(({ id, title, replaced: stored }) => {
    const replaced = stored && (JSON.parse(stored) as NonNullable<KnowledgeReview["replaced"]>);
    return { id, title, ...(marks.has(id) ? { forked: true as const } : {}), ...(replaced ? { replaced } : {}) };
  });
  const { total } = db.prepare(`SELECT COUNT(*) AS total ${from}`).get(sessionId) as { total: number };
  return { items, total };
}

/** The current reports that cite the Session and that a reader can open, newest first, and how many cannot be told. */
function citingReports(
  db: DatabaseSync,
  projectId: string,
  sessionId: string,
): { items: VoidImpactReport[]; count: number; unreadable: number } {
  let unreadable = 0;
  const heads = new Map<string, string | undefined>();
  const citing = new Map<string, ReportRow>();
  const rows = db
    .prepare(PROJECT_REPORTS_SQL)
    .iterate(JSON.stringify([sessionId]), projectId) as IterableIterator<ReportRow>;
  for (const row of rows) {
    if (!row.cites && !row.unreadable) continue;
    const key = JSON.stringify(REPORT_GROUP_COLUMNS.map((column) => row[column]));
    if (!heads.has(key)) heads.set(key, reportGroupUnreplaced(db, row)[0]);
    if (heads.get(key) !== row.id) continue;
    if (row.unreadable) unreadable += 1;
    else citing.set(row.id, row);
  }
  const found = [...readableReports(db, [...citing.keys()])]
    .map((id) => citing.get(id)!)
    .sort((left, right) => right.created_at.localeCompare(left.created_at) || right.id.localeCompare(left.id));
  return {
    items: found.slice(0, VOID_IMPACT_LIST_LIMIT).map(namedReport),
    count: found.length,
    unreadable,
  };
}

function namedReport(row: NamedReportRow): VoidImpactReport {
  return {
    id: row.id,
    ...(row.project_id === null ? {} : { projectId: row.project_id }),
    title: redactText(row.title).value,
    period: row.period,
    rangeFrom: row.range_from,
    rangeTo: row.range_to,
  };
}

/**
 * The reports over all projects whose source list nobody can read, newest first, without those of `deletedRequestIds`.
 * A report of one project goes with that project, whatever its list says.
 */
export function undeterminedReports(db: DatabaseSync, deletedRequestIds: readonly string[] = []): UndeterminedReports {
  const unreadable = storedCaseSql("source_session_ids_json", SOURCES, { value: "0", absent: "0", unreadable: "1" });
  const found = db
    .prepare(
      `SELECT id, project_id, period, range_from, range_to, title FROM report_summaries
       WHERE project_id IS NULL AND ${unreadable} AND request_id NOT IN (SELECT value FROM json_each(?))
       ORDER BY created_at DESC, id DESC`,
    )
    .all(JSON.stringify(deletedRequestIds)) as NamedReportRow[];
  return { items: found.slice(0, VOID_IMPACT_LIST_LIMIT).map(namedReport), count: found.length };
}

/**
 * The reports `ReportPresentationService.base` would show, in one pass: a list of at most the limit's names, none of a
 * Session of another project, and sections that cite only those. Each cited Session is looked up once, however many
 * reports cite it. Their project is tracked already, as the Session's own is.
 */
function* readableReports(db: DatabaseSync, reportIds: readonly string[]): Generator<string, void, undefined> {
  const projects = new Map<string, string | undefined>();
  const lookUp = db.prepare(
    `SELECT s.id, s.project_id FROM ${byIdList("idx_sessions_id_project", "s")} ON s.id = ids.value`,
  );
  const learn = (ids: readonly string[]) => {
    const unknown = ids.filter((id) => !projects.has(id));
    if (unknown.length === 0) return;
    for (const id of unknown) projects.set(id, undefined);
    for (const row of lookUp.all(idListJson(unknown)) as Array<{ id: string; project_id: string }>)
      projects.set(row.id, row.project_id);
  };
  const rows = db
    .prepare(
      `SELECT r.id, r.project_id, r.source_session_ids_json AS sources,
         json_array(${REPORT_SECTION_KEYS.map((key) => `r.${REPORT_BLOCK_COLUMNS[key]}`).join(", ")}) AS sections
       FROM ${byIdList("sqlite_autoindex_report_summaries_1", "r")} ON r.id = ids.value`,
    )
    .iterate(idListJson(reportIds)) as IterableIterator<StoredReport>;
  for (const row of rows) {
    const sources = storedIds(row.sources);
    if (!sources) continue;
    if (row.project_id !== null) {
      learn(sources);
      if (sources.some((id) => (projects.get(id) ?? row.project_id) !== row.project_id)) continue;
    }
    const cited = new Set(sources);
    const sections = JSON.parse(row.sections) as Array<string | null>;
    if (sections.every((section) => citesOnly(section, cited))) yield row.id;
  }
}

interface StoredReport {
  id: string;
  project_id: string | null;
  sources: string;
  /** The stored text of each section, as a JSON array. */
  sections: string;
}

function storedIds(json: string): string[] | undefined {
  const ids = withoutWord(decode(CELLS.report_summaries.source_session_ids_json, json), "beside");
  return ids && ids.length <= REPORT_SOURCE_SESSION_LIMIT ? ids : undefined;
}

/** A section nobody can read is named as such in the report, which is shown. */
function citesOnly(section: string | null, sources: ReadonlySet<string>): boolean {
  const blocks = withoutWord(decode(CELLS.report_summaries.highlights_json, section), "beside") ?? [];
  return blocks.every((block) => block.sourceSessionIds.every((id) => sources.has(id)));
}
