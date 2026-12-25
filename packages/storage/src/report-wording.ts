import type { ReportInsight, WorkSessionRecord } from "@work-intelligence/core";

import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import { REPORT_RISK_TEXT, type ReportRiskCode } from "./report-summary-text.js";

export interface ReportRiskFact {
  code: ReportRiskCode;
  sourceSessionIds: string[];
}

/** The data risks of the listed Sessions, in the order the report gives them. */
export function reportRiskFacts(
  sessions: readonly WorkSessionRecord[],
  hasSnapshot: (sessionId: string) => boolean,
): ReportRiskFact[] {
  const status = (session: WorkSessionRecord) => session.verification?.status ?? "not_supplied";
  const of = (code: ReportRiskCode, holds: (session: WorkSessionRecord) => boolean): ReportRiskFact => ({
    code,
    sourceSessionIds: sessions.filter(holds).map((session) => session.id),
  });
  return [
    of("not_supplied", (session) => status(session) === "not_supplied"),
    of("not_run", (session) => status(session) === "not_run"),
    of("failed", (session) => status(session) === "failed"),
    of("gaps", (session) => status(session) === "passed" && Boolean(session.verification?.gaps?.length)),
    of("no_handoff", (session) => !hasSnapshot(session.id)),
    of("no_files", (session) => session.changedFiles.length === 0),
  ].filter((risk) => risk.sourceSessionIds.length > 0);
}

export function reportRisk({ code, sourceSessionIds }: ReportRiskFact, language: DisplayLanguage): ReportInsight {
  const { kind, wording } = REPORT_RISK_TEXT[code];
  return { kind, ...wording[language]({ count: sourceSessionIds.length }), sourceSessionIds };
}
