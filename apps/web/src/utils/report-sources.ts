import type { ReportSourceNotice, ReportSourceReason } from "@work-intelligence/core";
import type { MessageKey } from "../i18n";

export const sourceReasonKeys: Record<ReportSourceReason, MessageKey> = {
  changed: "presentation.sourcesChanged",
  voided: "presentation.sourcesVoided",
  missing: "presentation.sourcesMissing",
  untracked: "presentation.sourcesUntracked",
  unknown: "presentation.sourcesUnknown",
};

/** The cited Sessions grouped by why they need another look. */
export function noticesByReason(notices: readonly ReportSourceNotice[]) {
  const groups = new Map<ReportSourceReason, string[]>();
  for (const { sessionId, reason } of notices) {
    const ids = groups.get(reason);
    if (ids) ids.push(sessionId);
    else groups.set(reason, [sessionId]);
  }
  return [...groups].map(([reason, sessionIds]) => ({ reason, sessionIds }));
}
