import {
  VERIFICATION_STATUSES,
  type ReportEvidence,
  type ReportInsight,
  type WorkReport,
  type WorkSessionRecord,
} from "@work-intelligence/core";

import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import { REPORT_EVIDENCE_TEXT, REPORT_RISK_TEXT, type ReportRiskCode } from "./report-summary-text.js";

export interface ReportRiskFact {
  code: ReportRiskCode;
  /** Every Session of the period it holds for. */
  count: number;
  /** Those of them the report lists. */
  sourceSessionIds: string[];
}

function reportEvidenceIn(item: ReportEvidence, session: WorkSessionRecord, language: DisplayLanguage): ReportEvidence {
  if (item.kind === "handoff") return { ...item, ...REPORT_EVIDENCE_TEXT.handoff[language]() };
  if (item.kind === "verification" && session.verification) {
    return { ...item, ...REPORT_EVIDENCE_TEXT.verification[language](session.verification) };
  }
  if (item.kind === "changed-files") {
    return { ...item, ...REPORT_EVIDENCE_TEXT.changedFiles[language]({ count: session.changedFiles.length }) };
  }
  return item;
}

/**
 * The data risks of a period by its counts, in the order the report gives them, naming the Sessions it lists. Each test
 * holds for the stored values its count does, damaged ones too (`SESSION_VERIFICATION_SQL`, `NO_FILES_SQL`).
 */
export function reportRiskFacts(
  counts: Readonly<Record<ReportRiskCode, number>>,
  sessions: readonly WorkSessionRecord[],
  hasSnapshot: (sessionId: string) => boolean,
): ReportRiskFact[] {
  const status = (session: WorkSessionRecord) =>
    VERIFICATION_STATUSES.find((known) => known === session.verification?.status) ?? "not_supplied";
  const listsGaps = ({ verification }: WorkSessionRecord) =>
    Array.isArray(verification?.gaps) && verification.gaps.length > 0;
  const of = (code: ReportRiskCode, holds: (session: WorkSessionRecord) => boolean): ReportRiskFact => ({
    code,
    count: counts[code],
    sourceSessionIds: sessions.filter(holds).map((session) => session.id),
  });
  return [
    of("not_supplied", (session) => status(session) === "not_supplied"),
    of("not_run", (session) => status(session) === "not_run"),
    of("failed", (session) => status(session) === "failed"),
    of("gaps", (session) => status(session) === "passed" && listsGaps(session)),
    of("no_handoff", (session) => !hasSnapshot(session.id)),
    of("no_files", (session) => session.changedFiles.length === 0),
  ].filter((risk) => risk.count > 0);
}

export function reportRisk(
  { code, count, sourceSessionIds }: ReportRiskFact,
  language: DisplayLanguage,
): ReportInsight {
  const { kind, wording } = REPORT_RISK_TEXT[code];
  return { kind, ...wording[language]({ count }), sourceSessionCount: count, sourceSessionIds };
}

/**
 * The report with its risks and evidence worded in `language`, from facts and never from their text, so a user's words
 * stay as written. In "zh-TW" it equals the report. Every evidence row belongs to a listed Session.
 */
export function reportInLanguage(
  report: WorkReport,
  risks: readonly ReportRiskFact[],
  language: DisplayLanguage,
): WorkReport {
  const sessions = new Map(report.sessions.map((session) => [session.id, session]));
  return {
    ...report,
    risks: risks.map((fact) => reportRisk(fact, language)),
    evidence: report.evidence.map((item) => reportEvidenceIn(item, sessions.get(item.sessionId)!, language)),
  };
}
