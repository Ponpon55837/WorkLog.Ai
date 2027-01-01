import { partiallyVerifiedStatus, unreadableStatus } from "./status";
import type { TrendCounts } from "./report-trend";
import { t } from "../i18n";

/** The results the report draws, in the order they stack and are listed; those nobody can read only where there are any. */
export function verifyMarks(drawn: readonly (TrendCounts | null)[]): { key: keyof TrendCounts; label: string }[] {
  return [
    { key: "passed", label: t("reports.groupPassed") },
    { key: "partial", label: partiallyVerifiedStatus.label },
    { key: "failed", label: t("reports.groupFailed") },
    { key: "none", label: t("reports.notChecked") },
    ...(drawn.some((counts) => counts?.unreadable)
      ? [{ key: "unreadable" as const, label: unreadableStatus.label }]
      : []),
  ];
}
