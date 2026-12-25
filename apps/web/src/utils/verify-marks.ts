import { partiallyVerifiedStatus } from "./status";
import type { TrendCounts } from "./report-trend";
import { t } from "../i18n";

/** The four results the report draws, in the order they stack and are listed. */
export function verifyMarks(): { key: keyof TrendCounts; label: string }[] {
  return [
    { key: "passed", label: t("reports.groupPassed") },
    { key: "partial", label: partiallyVerifiedStatus.label },
    { key: "failed", label: t("reports.groupFailed") },
    { key: "none", label: t("reports.notChecked") },
  ];
}
