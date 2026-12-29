import type { ReportInsight, WorkSessionRecord } from "@work-intelligence/core";
import { t, type MessageKey } from "../i18n";

export interface ReportReminder {
  key: string;
  title: string;
  detail: string;
  sessionIds: string[];
}

/** Which verification reminder it is, read from the Sessions it names (one or more) rather than from the server's words. */
function verificationKey(sessions: readonly WorkSessionRecord[]): MessageKey {
  const statuses = sessions.map((session) => session.verification?.status);
  if (statuses.every((status) => status === undefined)) return "reports.reminderNotReported";
  if (statuses.every((status) => status === "not_run")) return "reports.reminderNotRun";
  if (statuses.every((status) => status === "failed")) return "reports.reminderFailed";
  return "reports.reminderGaps";
}

/**
 * The server's data risks in the page's own words. Its labels name fields of the record, so only the kind, the named
 * Sessions and (for the two metadata risks and a hotspot's file) a name the label always holds are read from it. A risk
 * counts the whole period and names only Sessions the report lists: what those cannot tell is said in the server's words.
 */
export function reportReminder(risk: ReportInsight, byId: ReadonlyMap<string, WorkSessionRecord>): ReportReminder {
  const sessions = risk.sourceSessionIds.flatMap((id) => byId.get(id) ?? []);
  const count = risk.sourceSessionCount;
  const base = { key: risk.label + risk.detail, sessionIds: risk.sourceSessionIds };
  if (risk.kind === "hotspot") {
    const failed = sessions.filter((session) => session.verification?.status === "failed").length;
    const path = risk.label.replace(/^[^:：]*[:：]\s*/, "");
    const counted = t(failed ? "reports.reminderHotspotFailed" : "reports.reminderHotspotDetail", { count, failed });
    return {
      ...base,
      title: t("reports.reminderHotspot", { path }),
      detail: sessions.length === count ? counted : risk.detail,
    };
  }
  if (risk.kind === "verification" && sessions.length > 0) {
    return { ...base, title: t(verificationKey(sessions), { count }), detail: "" };
  }
  if (risk.kind === "metadata") {
    const key = /handoff/i.test(risk.label) ? "reports.reminderNoHandoff" : "reports.reminderNoFiles";
    return { ...base, title: t(key, { count }), detail: "" };
  }
  return { ...base, title: risk.label, detail: risk.detail };
}
