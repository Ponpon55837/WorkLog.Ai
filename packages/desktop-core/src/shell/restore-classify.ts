import type { DatabaseInitializationErrorCode, DesktopInspectedBackup } from "@work-intelligence/schema";
import type {
  BackupInspectOutcome,
  BackendActivityReport,
  DatabaseRestoreOutcome,
} from "../backend/backend-supervisor.js";
import type { BusyOperationInfo } from "../operations/coordinator.js";
import type {
  BackupProblem,
  RestoreBackupLabel,
  RestoreBackupView,
  RestoreBusyDetail,
  RestoreFailureReason,
} from "./restore-types.js";

export interface RestoreEntry {
  readonly path: string;
  readonly view: Omit<RestoreBackupView, "backupId">;
}

// A status the protocol gains without a row here fails the build.
const FAILURE_OF_STATUS: Record<
  Exclude<Extract<DatabaseRestoreOutcome, { outcome: "checked" }>["result"]["status"], "stopped">,
  RestoreFailureReason | null
> = {
  ok: null,
  "in-use": "agents-running",
  locked: "locked",
  "no-space": "no-space",
  "newer-schema": "newer-schema",
  "not-database": "not-database",
  corrupt: "corrupt",
  "verify-failed": "verify-failed",
  missing: "missing",
  "same-file": "same-file",
  "upgrade-not-allowed": "migration-blocked-by-storage",
  failed: "failed",
};

export function problemOf(item: Pick<DesktopInspectedBackup, "status">): BackupProblem | null {
  return item.status === "ok" ? null : item.status;
}

export function viewOf(
  item: DesktopInspectedBackup,
  options: { readonly picked?: boolean; readonly modifiedAt?: string | null } = {},
): Omit<RestoreBackupView, "backupId"> {
  const label: RestoreBackupLabel = options.picked ? "picked" : (item.kind ?? "manual");
  return {
    label,
    fileName: item.fileName,
    createdAt: item.createdAt ?? options.modifiedAt ?? null,
    bytes: item.bytes,
    schemaVersion: item.schemaVersion ?? null,
    projects: item.projects ?? null,
    sessions: item.sessions ?? null,
    problem: problemOf(item),
  };
}

export function inspectedItems(outcome: BackupInspectOutcome): readonly DesktopInspectedBackup[] | null {
  return outcome.outcome === "checked" ? outcome.result.items : null;
}

export function restoreFailureOf(
  outcome: DatabaseRestoreOutcome,
): RestoreFailureReason | DatabaseInitializationErrorCode | null {
  if (outcome.outcome === "unknown") return "outcome-unknown";
  if (outcome.outcome === "failed") return "failed";
  if (outcome.result.status === "stopped") return outcome.result.code;
  return FAILURE_OF_STATUS[outcome.result.status];
}

export function busyDetailOf(inputs: {
  readonly current: Pick<BusyOperationInfo, "kind"> | null;
  readonly pageAction: boolean;
  readonly activity: BackendActivityReport | null;
}): RestoreBusyDetail | null {
  if (inputs.current) return { source: "operation", operation: inputs.current.kind };
  if (inputs.pageAction) return { source: "page-action" };
  if (inputs.activity === null) return null;
  if (inputs.activity.status === "unknown") return { source: "unknown" };
  return inputs.activity.busy.length > 0 ? { source: "activity", activities: [...inputs.activity.busy] } : null;
}
