import type { DatabaseSync } from "node:sqlite";
import { missingTerms, parseListSearchTerms } from "@work-intelligence/core";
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

/** The first three files that hold every word, or else any of them. */
function namedFiles(files: readonly string[], words: readonly string[]): string[] {
  const missing = (file: string) => missingTerms(words, [file]).length;
  const whole = files.filter((file) => missing(file) === 0);
  return (whole.length ? whole : files.filter((file) => missing(file) < words.length)).slice(0, 3);
}

/**
 * The evidence a report filter keeps: of one kind, and/or with each word of the query in its own text or in its
 * Session's title or project name. The input holds every candidate, so every reader must pass it here. A Session's
 * events: those that hold the words themselves, all but the ones the title and the project name hold; with no such event
 * and no word left to hold, the first. Its changed files: the reference names the first three found (`namedFiles`), or
 * else the first three.
 */
export function filterReportEvidence(
  evidence: readonly EvidenceCandidate[],
  filter: { evidenceKind?: ReportEvidenceKind; evidenceQuery?: string },
): ReportEvidence[] {
  const words = parseListSearchTerms(filter.evidenceQuery ?? "").terms;
  const missingOf = new Map<string, string[]>();
  /** The words its Session's title and project name lack. */
  const missingAbove = ({ sessionId, sessionTitle, projectName = "" }: ReportEvidence): string[] => {
    const known = missingOf.get(sessionId) ?? missingTerms(words, [sessionTitle, projectName]);
    missingOf.set(sessionId, known);
    return known;
  };
  const missingIn = (terms: readonly string[], { label, detail, reference = "", files = [] }: EvidenceCandidate) =>
    missingTerms(terms, [label, detail, reference, ...files]).length;
  const wantedOf = (item: ReportEvidence): readonly string[] => {
    const missing = missingAbove(item);
    return missing.length ? missing : words;
  };
  const isTold = (item: EvidenceCandidate) => words.length > 0 && missingIn(wantedOf(item), item) === 0;
  const kept = evidence.filter(({ kind }) => !filter.evidenceKind || kind === filter.evidenceKind);
  const told = new Set(kept.filter((item) => item.kind === "event" && isTold(item)).map((item) => item.sessionId));
  const previewed = new Set<string>();
  const isShown = (item: EvidenceCandidate): boolean => {
    if (item.kind === "event" && told.has(item.sessionId)) return isTold(item);
    if (item.kind === "event" && previewed.has(item.sessionId)) return false;
    if (item.kind === "event") previewed.add(item.sessionId);
    return missingIn(missingAbove(item), item) === 0;
  };
  return kept.filter(isShown).map(({ files, ...item }) => {
    const named = namedFiles(files ?? [], wantedOf(item));
    return named.length ? { ...item, reference: named.join(", ") } : item;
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
