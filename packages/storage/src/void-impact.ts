import type { DatabaseSync } from "node:sqlite";
import type {
  ScanCompleteness,
  SessionVoidImpactResult,
  VoidImpactPage,
  VoidImpactReport,
  WorkSessionRecord,
} from "@work-intelligence/core";
import { citesSessionsSql } from "./cites-sessions.js";
import { windowHit } from "./query/scan-window.js";
import { ReportPresentationError, type ReportPresentationService } from "./report-presentation-service.js";
import { REPORT_GROUP_COLUMNS, reportGroupUnreplaced, type ReportGroup } from "./report-versions.js";
import type { SessionAdmission } from "./session-record-service.js";
import { runReadTransaction } from "./sqlite-transaction.js";

export interface VoidImpactBudget {
  reportRowBytes: number;
  reportSources: number;
}

export interface VoidImpactDependencies {
  writeAdmission: (sessionId: string) => SessionAdmission;
  getSessionById: (sessionId: string) => WorkSessionRecord | undefined;
  pagesCitingSessions: (projectId: string, sessionIds: ReadonlySet<string>) => VoidImpactPage[];
  /** The check the report presentation makes before it shows a report. */
  reportBase: ReportPresentationService["base"];
}

type ReportRow = ReportGroup & {
  id: string;
  period: VoidImpactReport["period"];
  range_from: string;
  range_to: string;
  created_at: string;
  bytes: number;
  cites: number;
};

const VOID_IMPACT_ROW_BYTES_BUDGET = 104_857_600;
const VOID_IMPACT_SOURCE_BUDGET = 40_000;
const VOID_IMPACT_LIST_LIMIT = 50;
const REPORT_WINDOW_ID = "voidImpact.reports";

const REPORT_TEXT_COLUMNS = [
  "title",
  "executive_summary",
  "themes_json",
  "highlights_json",
  "verification_json",
  "comparison_json",
  "risks_json",
  "decisions_json",
  "next_steps_json",
  "source_session_ids_json",
] as const;

// NOT INDEXED on purpose: in file order the cold read is several times faster than through the project index.
const PROJECT_REPORTS_SQL = `SELECT r.id, r.project_id, r.period, r.range_from, r.range_to, r.calendar_key, r.created_at,
    ${REPORT_TEXT_COLUMNS.map((column) => `octet_length(r.${column})`).join(" + ")} AS bytes,
    ${citesSessionsSql("r.source_session_ids_json")} AS cites
  FROM report_summaries r NOT INDEXED
  WHERE r.project_id = ? OR r.project_id IS NULL`;

/**
 * The published Knowledge pages and the current, visible reports that cite a Session, read from the facts in one read
 * transaction. It writes nothing and takes no part in the void.
 */
export function readSessionVoidImpact(
  db: DatabaseSync,
  dependencies: VoidImpactDependencies,
  sessionId: string,
  budget: VoidImpactBudget = { reportRowBytes: VOID_IMPACT_ROW_BYTES_BUDGET, reportSources: VOID_IMPACT_SOURCE_BUDGET },
): SessionVoidImpactResult {
  return runReadTransaction(db, () => {
    const admission = dependencies.writeAdmission(sessionId);
    if ("refused" in admission) return admission.refused;
    if (admission.found.voided) {
      return { outcome: "session_void_updated", duplicate: true, session: dependencies.getSessionById(sessionId)! };
    }
    const projectId = admission.found.project.id;
    const pages = dependencies.pagesCitingSessions(projectId, new Set([sessionId]));
    const reports = citingReports(db, dependencies.reportBase, projectId, sessionId, budget);
    return {
      outcome: "session_void_impact",
      sessionId,
      pages: { items: pages.slice(0, VOID_IMPACT_LIST_LIMIT), total: pages.length },
      reports,
    };
  });
}

function citingReports(
  db: DatabaseSync,
  reportBase: VoidImpactDependencies["reportBase"],
  projectId: string,
  sessionId: string,
  budget: VoidImpactBudget,
): { items: VoidImpactReport[]; count: number; completeness: ScanCompleteness } {
  const sourceCount = db.prepare(
    "SELECT json_array_length(source_session_ids_json) AS count FROM report_summaries WHERE id = ?",
  );
  const heads = new Map<string, string | undefined>();
  const found: Array<VoidImpactReport & { createdAt: string }> = [];
  let completeness: ScanCompleteness = { state: "complete" };
  let bytes = 0;
  let sources = 0;
  const rows = db
    .prepare(PROJECT_REPORTS_SQL)
    .iterate(JSON.stringify([sessionId]), projectId) as IterableIterator<ReportRow>;
  for (const row of rows) {
    bytes += row.bytes;
    if (bytes > budget.reportRowBytes) {
      completeness = windowHit(REPORT_WINDOW_ID, bytes, budget.reportRowBytes, "work_budget");
      break;
    }
    if (!row.cites) continue;
    const key = JSON.stringify(REPORT_GROUP_COLUMNS.map((column) => row[column]));
    if (!heads.has(key)) heads.set(key, reportGroupUnreplaced(db, row)[0]);
    if (heads.get(key) !== row.id) continue;
    const { count } = sourceCount.get(row.id) as { count: number };
    if (sources + count > budget.reportSources) {
      completeness = windowHit(REPORT_WINDOW_ID, sources, budget.reportSources, "work_budget");
      break;
    }
    sources += count;
    const title = visibleTitle(reportBase, row.id);
    if (title === undefined) continue;
    found.push({
      id: row.id,
      ...(row.project_id === null ? {} : { projectId: row.project_id }),
      title,
      period: row.period,
      rangeFrom: row.range_from,
      rangeTo: row.range_to,
      createdAt: row.created_at,
    });
  }
  found.sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id));
  return {
    items: found.slice(0, VOID_IMPACT_LIST_LIMIT).map(({ createdAt: _createdAt, ...report }) => report),
    count: found.length,
    completeness,
  };
}

/** `headId`: the current version of its group. */
function visibleTitle(reportBase: VoidImpactDependencies["reportBase"], headId: string): string | undefined {
  try {
    return reportBase(headId, new Set([headId])).summary.title;
  } catch (error) {
    if (error instanceof ReportPresentationError) return undefined;
    throw error;
  }
}
