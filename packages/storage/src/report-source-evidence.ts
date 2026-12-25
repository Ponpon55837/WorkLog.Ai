import type { DatabaseSync } from "node:sqlite";
import type { ReportEvidence, ReportEvidenceKind, ReportSource, WorkSessionRecord } from "@work-intelligence/core";
import { eventColumns } from "./session-record-codecs.js";
import { verificationStatusLabel, type ReportEventRow } from "./report-utils.js";
import {
  byIdList,
  idListJson,
  PROJECT_NAME_SQL,
  SESSION_EVENTS_FROM,
  SESSION_TITLE_SQL,
  TRACKED_PROJECT_SQL,
} from "./query/single-candidate.js";

type SnapshotRow = { session_id: string; source_path: string | null };
type EvidenceRow = {
  id: string;
  session_id: string;
  kind: string;
  reference: string;
  summary: string | null;
  session_title: string;
  project_name: string | null;
};

function getSourceReportEvidence(db: DatabaseSync, sessions: WorkSessionRecord[]): ReportEvidence[] {
  if (!sessions.length) return [];
  const ids = idListJson(sessions.map((session) => session.id));
  const snapshots = db
    .prepare(
      `SELECT rs.session_id, rs.source_path FROM ${byIdList("idx_snapshots_session_captured", "rs")} ON rs.session_id = ids.value
    WHERE ${TRACKED_PROJECT_SQL("rs")}
    ORDER BY rs.captured_at ASC, rs.id ASC`,
    )
    .all(ids) as SnapshotRow[];
  const snapshotsBySession = new Map(snapshots.map((row) => [row.session_id, row]));
  const events = db
    .prepare(
      `SELECT ${eventColumns("e")}, s.project_id FROM ${SESSION_EVENTS_FROM}
    WHERE ${TRACKED_PROJECT_SQL("s")} AND e.type IN ('verification', 'note', 'closing')
    ORDER BY e.occurred_at ASC, e.id ASC`,
    )
    .all(ids) as unknown as ReportEventRow[];
  const eventsBySession = new Map<string, ReportEventRow[]>();
  for (const event of events) {
    const group = eventsBySession.get(event.session_id) ?? [];
    group.push(event);
    eventsBySession.set(event.session_id, group);
  }
  const attachedEvidenceRows = db
    .prepare(
      `SELECT e.*, ${SESSION_TITLE_SQL("e")} AS session_title, ${PROJECT_NAME_SQL("e")} AS project_name
    FROM ${byIdList("idx_evidence_session_live", "e")} ON e.session_id = ids.value
    WHERE e.voided_at IS NULL AND ${TRACKED_PROJECT_SQL("e")}
    ORDER BY e.captured_at ASC, e.id ASC`,
    )
    .all(ids) as EvidenceRow[];
  return buildSourceReportEvidence(sessions, snapshotsBySession, eventsBySession, attachedEvidenceRows);
}

/** Every candidate, unfiltered: each eligible event of a Session, not only the one a preview shows. */
export function buildSourceReportEvidence(
  sessions: WorkSessionRecord[],
  snapshotsBySession: ReadonlyMap<string, SnapshotRow>,
  eventsBySession: ReadonlyMap<string, ReportEventRow[]>,
  attachedEvidenceRows: readonly EvidenceRow[],
): ReportEvidence[] {
  const evidence: ReportEvidence[] = [];
  for (const session of sessions) {
    const snapshot = snapshotsBySession.get(session.id);
    if (snapshot) {
      evidence.push({
        sessionId: session.id,
        sessionTitle: session.title,
        projectName: session.projectName,
        kind: "handoff",
        label: "Handoff snapshot",
        detail: "Closing handoff 已保存為 raw snapshot。",
        reference: snapshot.source_path ?? "captured handoff",
      });
    }
    if (session.verification) {
      evidence.push({
        sessionId: session.id,
        sessionTitle: session.title,
        projectName: session.projectName,
        kind: "verification",
        label: `Verification ${verificationStatusLabel(session.verification.status)}`,
        detail: [
          session.verification.summary ?? "Agent 提供了 verification 狀態。",
          ...(session.verification.gaps?.length ? [`未驗證範圍 ${session.verification.gaps.length} 項。`] : []),
        ].join(" "),
      });
    }
    if (session.changedFiles.length) {
      evidence.push({
        sessionId: session.id,
        sessionTitle: session.title,
        projectName: session.projectName,
        kind: "changed-files",
        label: "Changed files metadata",
        detail: `記錄 ${session.changedFiles.length} 個檔案變更；不等同 Git commit。`,
        reference: session.changedFiles.slice(0, 3).join(", "),
      });
    }
    for (const event of eventsBySession.get(session.id) ?? []) {
      if (event.type !== "verification" && event.type !== "note" && event.type !== "closing") continue;
      evidence.push({
        sessionId: session.id,
        sessionTitle: session.title,
        projectName: session.projectName,
        kind: "event",
        label: `${event.type} event`,
        detail: event.summary,
        reference: event.id,
      });
    }
  }
  for (const item of attachedEvidenceRows) {
    evidence.push({
      sessionId: item.session_id,
      sessionTitle: item.session_title,
      projectName: item.project_name ?? undefined,
      kind: "attached",
      label: `Evidence · ${item.kind}`,
      detail: item.summary ?? item.reference,
      reference: item.reference,
      evidenceId: item.id,
    });
  }

  return evidence;
}

/**
 * The evidence a report filter keeps: of one kind, and/or whose text holds the query (case-insensitive). A Session's
 * events are previewed by the first one unless the query tells them apart: with no query, or one that its title or
 * project name already holds, only the first is kept. The input holds every event, so every reader must pass it here.
 */
export function filterReportEvidence(
  evidence: readonly ReportEvidence[],
  filter: { evidenceKind?: ReportEvidenceKind; evidenceQuery?: string },
): ReportEvidence[] {
  const query = filter.evidenceQuery?.trim().toLowerCase();
  const holds = (...values: Array<string | undefined>) =>
    !query || values.some((value) => value?.toLowerCase().includes(query));
  const previewed = new Set<string>();
  return evidence.filter((item) => {
    if (filter.evidenceKind && item.kind !== filter.evidenceKind) return false;
    if (item.kind === "event" && holds(item.sessionTitle, item.projectName)) {
      if (previewed.has(item.sessionId)) return false;
      previewed.add(item.sessionId);
      return true;
    }
    return holds(item.label, item.detail, item.reference, item.sessionTitle, item.projectName);
  });
}

/** Each Session with its own evidence, in the Sessions' order: the unit a report page is cut by. */
export function reportSources(
  db: DatabaseSync,
  sessions: readonly WorkSessionRecord[],
  filter: { evidenceKind?: ReportEvidenceKind; evidenceQuery?: string } = {},
): ReportSource[] {
  const bySession = new Map<string, ReportEvidence[]>(sessions.map((session) => [session.id, []]));
  for (const item of filterReportEvidence(getSourceReportEvidence(db, [...sessions]), filter)) {
    bySession.get(item.sessionId)?.push(item);
  }
  return sessions.map((session) => ({ session, evidence: bySession.get(session.id) ?? [] }));
}
