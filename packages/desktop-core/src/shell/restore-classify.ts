import type {
  DatabaseInitializationErrorCode,
  DesktopCopyResultMessage,
  DesktopInspectedBackup,
} from "@work-intelligence/schema";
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
  /** U(backup), as the child found it: restoring it upgrades it (#666). */
  readonly needsMigration: boolean;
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
  "target-exists": "failed",
  "upgrade-not-allowed": "migration-blocked-by-storage",
  "preview-changed": "preview-changed",
  failed: "failed",
};

type RestoreStatus = Extract<DatabaseRestoreOutcome, { outcome: "checked" }>["result"]["status"];

/**
 * A restore to a new local file, answered as a copy is (#666): the way out runs the copy's sequence with only the write
 * replaced. `in-use`: another program holds the new name, so the file there is not the App's to remove.
 */
const COPY_STATUS_OF_RESTORE: Readonly<Record<Exclude<RestoreStatus, "stopped">, DesktopCopyResultMessage["status"]>> =
  {
    ok: "ok",
    "in-use": "target-exists",
    locked: "failed",
    "no-space": "no-space",
    "newer-schema": "failed",
    "not-database": "failed",
    corrupt: "failed",
    "verify-failed": "integrity-failed",
    missing: "failed",
    "same-file": "failed",
    "target-exists": "target-exists",
    "upgrade-not-allowed": "failed",
    "preview-changed": "failed",
    failed: "failed",
  };

export function copyStatusOfRestore(outcome: DatabaseRestoreOutcome): DesktopCopyResultMessage["status"] {
  if (outcome.outcome !== "checked") return "failed";
  const { result } = outcome;
  if (result.status !== "stopped") return COPY_STATUS_OF_RESTORE[result.status];
  if (result.code === "DATABASE_DISK_FULL") return "no-space";
  return result.code === "DATABASE_NEEDS_RECOVERY" ? "needs-recovery" : "failed";
}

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
