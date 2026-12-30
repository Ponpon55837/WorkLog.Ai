import type { ReportPageRisk, ReportRiskCode } from "@work-intelligence/core";
import { t, type MessageKey } from "../i18n";

export interface ReportReminder {
  key: string;
  title: string;
  detail: string;
  /** The newest work it holds for. */
  sessionId?: string;
}

const REMINDERS: Record<ReportRiskCode, MessageKey> = {
  not_supplied: "reports.reminderNotReported",
  not_run: "reports.reminderNotRun",
  failed: "reports.reminderFailed",
  gaps: "reports.reminderGaps",
  no_handoff: "reports.reminderNoHandoff",
  no_files: "reports.reminderNoFiles",
};

/** The server's risks in the page's own words: a server label names fields of the record. Only a file's name is read from one. */
export function reportReminder(risk: ReportPageRisk): ReportReminder {
  const count = risk.sourceSessionCount;
  const base = { key: risk.label, sessionId: risk.newestSessionId };
  if (risk.code !== "hotspot") return { ...base, title: t(REMINDERS[risk.code], { count }), detail: "" };
  const failed = risk.failedCount ?? 0;
  return {
    ...base,
    title: t("reports.reminderHotspot", { path: risk.label.replace(/^[^:：]*[:：]\s*/, "") }),
    detail: t(failed ? "reports.reminderHotspotFailed" : "reports.reminderHotspotDetail", { count, failed }),
  };
}
