import { compareDatabaseIdentity } from "../db-source/identity-compare.js";
import type { OperationRecord, RecoveryNotice } from "./journal-record.js";
import { upgradeEnding, type ProbeReport, type RecoveryDecision } from "./recovery.js";

export type RecoveryNoticeInput = Omit<RecoveryNotice, "acknowledged">;

function portOf(record: OperationRecord, key: "from" | "to"): number | null {
  const value = record.details?.[key];
  return typeof value === "number" ? value : null;
}

function notice(
  record: OperationRecord,
  kind: RecoveryNotice["kind"],
  ports: { port?: number | null; attempted?: number | null } = {},
): RecoveryNoticeInput {
  return { kind, operation: record.kind, port: ports.port ?? null, attemptedPort: ports.attempted ?? null };
}

export function describeRecovery(
  record: OperationRecord,
  decision: RecoveryDecision,
  report: ProbeReport | null,
): RecoveryNoticeInput | null {
  if (report?.oldServiceRunning && upgradeEnding(record, report) === "rolled-back") {
    return notice(record, "upgrade-other-service");
  }
  if (decision.action === "repair" || report === null) {
    return notice(record, "needs-repair", { port: report?.settingsPort ?? null });
  }
  if (record.kind === "change-db" && report.upgradeTargetInSettings === false && !report.oldServiceRunning) {
    return notice(record, "db-kept");
  }
  const ending = upgradeEnding(record, report);
  if (ending === "rolled-back") return notice(record, "upgrade-interrupted");
  if (ending === "committed") return notice(record, "upgrade-finished");
  switch (record.kind) {
    case "change-port": {
      const attempted = portOf(record, "to");
      return report.settingsPort !== null && report.settingsPort === attempted
        ? notice(record, "port-applied", { port: report.settingsPort, attempted })
        : notice(record, "port-kept", { port: report.settingsPort, attempted });
    }
    case "change-db":
      return record.selectedDb !== null &&
        report.dbIdentity !== null &&
        compareDatabaseIdentity(record.selectedDb, report.dbIdentity).same
        ? notice(record, "db-applied")
        : notice(record, "db-kept");
    case "legacy-disable":
      return notice(
        record,
        report.oldServiceRegistered || report.oldServiceRunning ? "legacy-present" : "legacy-disabled",
      );
    case "apply-agent":
      return notice(record, "agent-interrupted");
    case "takeover":
    case "restart":
    case "restore":
    case "maintenance":
      return null;
  }
}
