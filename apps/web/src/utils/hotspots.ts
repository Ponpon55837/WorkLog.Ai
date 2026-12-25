import type { Hotspot } from "@work-intelligence/core";
import { t } from "../i18n";

export function hotspotKey(item: Hotspot): string {
  return `${item.projectId}:${item.path}`;
}

export function hotspotFailureText(item: Hotspot): string {
  const rate = Math.round((item.failedCount / item.sessionCount) * 100);
  const notRun = item.notRunCount > 0 ? t("graph.notRun", { notRunCount: item.notRunCount }) : "";
  return t("graph.failed", { failedCount: item.failedCount, rate, notRun });
}
