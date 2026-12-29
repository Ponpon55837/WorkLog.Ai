import type { DatabaseSync } from "node:sqlite";
import type { ReportEvidence, ReportEvidenceKind, ReportSource, WorkSessionRecord } from "@work-intelligence/core";
import { REPORT_EVIDENCE_TEXT } from "./report-summary-text.js";
import type { ReportEventRow } from "./report-utils.js";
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
/** `files`: every changed file, for the search only; `filterReportEvidence` takes it off again. */
type EvidenceCandidate = ReportEvidence & { files?: readonly string[] };

/** What the evidence of some Sessions is made of, each oldest first. */
export interface ReportEvidenceRows {
  readonly sessionIds: ReadonlySet<string>;
  readonly snapshots: readonly SnapshotRow[];
  readonly events: readonly ReportEventRow[];
  readonly attached: readonly EvidenceRow[];
}

export function readEvidenceRows(db: DatabaseSync, sessions: readonly WorkSessionRecord[]): ReportEvidenceRows {
  const sessionIds = new Set(sessions.map((session) => session.id));
  if (!sessionIds.size) return { sessionIds, snapshots: [], events: [], attached: [] };
  const ids = idListJson(sessionIds);
  const snapshots = db
    .prepare(
      `SELECT rs.session_id, rs.source_path FROM ${byIdList("idx_snapshots_session_captured", "rs")} ON rs.session_id = ids.value
    WHERE ${TRACKED_PROJECT_SQL("rs")}
    ORDER BY rs.captured_at ASC, rs.id ASC`,
    )
    .all(ids) as SnapshotRow[];
  const events = db
    .prepare(
      `SELECT e.id, e.session_id, e.type, e.summary, e.occurred_at FROM ${SESSION_EVENTS_FROM}
    WHERE ${TRACKED_PROJECT_SQL("s")} AND e.type IN ('verification', 'note', 'closing')
    ORDER BY e.occurred_at ASC, e.id ASC`,
    )
    .all(ids) as unknown as ReportEventRow[];
  const attached = db
    .prepare(
      `SELECT e.id, e.session_id, e.kind, e.reference, e.summary, ${SESSION_TITLE_SQL("e")} AS session_title,
      ${PROJECT_NAME_SQL("e")} AS project_name
    FROM ${byIdList("idx_evidence_session_live", "e")} ON e.session_id = ids.value
    WHERE e.voided_at IS NULL AND ${TRACKED_PROJECT_SQL("e")}
    ORDER BY e.captured_at ASC, e.id ASC`,
    )
    .all(ids) as EvidenceRow[];
  return { sessionIds, snapshots, events, attached };
}

/** Every candidate, unfiltered: a Session's eligible events and changed files, not only those a preview shows. */
export function buildSourceReportEvidence(
  sessions: readonly WorkSessionRecord[],
  snapshotsBySession: ReadonlyMap<string, SnapshotRow>,
  { events, attached }: ReportEvidenceRows,
): EvidenceCandidate[] {
  const eventsBySession = new Map<string, ReportEventRow[]>();
  for (const event of events) {
    const own = eventsBySession.get(event.session_id);
    if (own) own.push(event);
    else eventsBySession.set(event.session_id, [event]);
  }
  const evidence: EvidenceCandidate[] = [];
  for (const session of sessions) {
    const snapshot = snapshotsBySession.get(session.id);
    if (snapshot) {
      evidence.push({
        sessionId: session.id,
        sessionTitle: session.title,
        projectName: session.projectName,
        kind: "handoff",
        ...REPORT_EVIDENCE_TEXT.handoff["zh-TW"](),
        reference: snapshot.source_path ?? "captured handoff",
      });
    }
    if (session.verification) {
      evidence.push({
        sessionId: session.id,
        sessionTitle: session.title,
        projectName: session.projectName,
        kind: "verification",
        ...REPORT_EVIDENCE_TEXT.verification["zh-TW"](session.verification),
      });
    }
    if (session.changedFiles.length) {
      evidence.push({
        sessionId: session.id,
        sessionTitle: session.title,
        projectName: session.projectName,
        kind: "changed-files",
        ...REPORT_EVIDENCE_TEXT.changedFiles["zh-TW"]({ count: session.changedFiles.length }),
        reference: session.changedFiles.slice(0, 3).join(", "),
        files: session.changedFiles,
      });
    }
    for (const event of eventsBySession.get(session.id) ?? []) {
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
  for (const item of attached) {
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
 * The evidence a report filter keeps: of one kind, and/or whose text holds the query (case-insensitive). The input holds
 * every candidate, so every reader must pass it here. A Session's events: those that hold the query themselves; with no
 * query, or one that only its title or project name holds, the first. Its changed files: the reference names the first
 * three that hold the query, else the first three.
 */
export function filterReportEvidence(
  evidence: readonly EvidenceCandidate[],
  filter: { evidenceKind?: ReportEvidenceKind; evidenceQuery?: string },
): ReportEvidence[] {
  const query = filter.evidenceQuery?.trim().toLowerCase();
  const holds = (...values: Array<string | undefined>) =>
    !query || values.some((value) => value?.toLowerCase().includes(query));
  const holdsItself = (item: ReportEvidence) => holds(item.label, item.detail, item.reference);
  const toldApart = new Set(
    query
      ? evidence.filter((item) => item.kind === "event" && holdsItself(item)).map((item) => item.sessionId)
      : undefined,
  );
  const previewed = new Set<string>();
  return evidence.flatMap(({ files, ...item }) => {
    if (filter.evidenceKind && item.kind !== filter.evidenceKind) return [];
    if (item.kind === "event") {
      if (toldApart.has(item.sessionId)) return holdsItself(item) ? [item] : [];
      if (previewed.has(item.sessionId) || !holds(item.sessionTitle, item.projectName)) return [];
      previewed.add(item.sessionId);
      return [item];
    }
    const named = query ? (files?.filter((file) => holds(file)) ?? []) : [];
    const shown = named.length ? { ...item, reference: named.slice(0, 3).join(", ") } : item;
    return holdsItself(shown) || holds(shown.sessionTitle, shown.projectName) ? [shown] : [];
  });
}

/**
 * Each Session with its own evidence, in the Sessions' order: the unit a report page is cut by. `read` is what the
 * caller's snapshot has read, used when it covers every one of them.
 */
export function reportSources(
  db: DatabaseSync,
  sessions: readonly WorkSessionRecord[],
  read: ReportEvidenceRows | undefined,
  filter: { evidenceKind?: ReportEvidenceKind; evidenceQuery?: string } = {},
): ReportSource[] {
  const bySession = new Map<string, ReportEvidence[]>(sessions.map((session) => [session.id, []]));
  const covered = read && sessions.every((session) => read.sessionIds.has(session.id));
  const rows = covered ? read : readEvidenceRows(db, sessions);
  const snapshots = new Map(rows.snapshots.map((row) => [row.session_id, row]));
  for (const item of filterReportEvidence(buildSourceReportEvidence(sessions, snapshots, rows), filter)) {
    bySession.get(item.sessionId)?.push(item);
  }
  return sessions.map((session) => ({ session, evidence: bySession.get(session.id) ?? [] }));
}
