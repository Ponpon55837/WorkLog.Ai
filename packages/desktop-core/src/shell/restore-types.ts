import type { DatabaseInitializationErrorCode } from "@work-intelligence/schema";
import type { OperationKind } from "../operations/journal-record.js";

export const BACKUP_PROBLEMS = ["newer-schema", "not-database", "corrupt", "unreadable", "missing"] as const;
export type BackupProblem = (typeof BACKUP_PROBLEMS)[number];

export type RestoreBackupLabel =
  "automatic" | "manual" | "migration" | "deletion" | "session_deletion" | "maintenance" | "import" | "picked";

export interface RestoreBackupView {
  readonly backupId?: string;
  readonly label: RestoreBackupLabel;
  readonly fileName: string;
  readonly createdAt: string | null;
  readonly bytes: number;
  readonly schemaVersion: number | null;
  readonly projects: number | null;
  readonly sessions: number | null;
  readonly problem: BackupProblem | null;
}

export type RestoreListResult =
  | {
      readonly ok: true;
      readonly backups: readonly RestoreBackupView[];
      readonly directoryReadable: boolean;
      readonly agentsRunning: boolean;
      readonly noDatabase: boolean;
    }
  | { readonly ok: false; readonly reason: "failed" | "invalid" };

export type RestoreNotComparedReason =
  "no-current" | "current-unreadable" | "other-schema" | "different-lineage" | "timeout";

/**
 * What the confirmation says the restore would replace: counts, or why there are none. Never a 0 for "not compared".
 * `currentUnchecked`: the restore holds no key of the current database, so it cannot see a later change to it.
 */
export type RestoreComparison = { readonly currentUnchecked?: true } & (
  | {
      readonly kind: "compared";
      readonly onlyCurrent: number;
      readonly onlyBackup: number;
      readonly stateChanged: number;
    }
  | { readonly kind: "not-compared"; readonly reason: RestoreNotComparedReason }
);

export type RestorePickResult =
  | { readonly ok: true; readonly backup: RestoreBackupView }
  | {
      readonly ok: false;
      readonly reason: "cancelled" | "invalid" | "failed" | BackupProblem;
      readonly schemaVersion?: number;
    };

export type RestoreBusyDetail =
  | { readonly source: "operation"; readonly operation: OperationKind }
  | { readonly source: "activity"; readonly activities: readonly string[] }
  | { readonly source: "page-action" }
  | { readonly source: "unknown" };

export const RESTORE_FAILURE_REASONS = [
  "expired",
  "cancelled",
  "busy",
  "agents-running",
  "locked",
  "no-space",
  "newer-schema",
  "not-database",
  "corrupt",
  "verify-failed",
  "missing",
  "same-file",
  "preview-changed",
  "migration-blocked-by-storage",
  "no-database",
  "start-failed",
  "outcome-unknown",
  "failed",
  "invalid",
] as const;
export type RestoreFailureReason = (typeof RESTORE_FAILURE_REASONS)[number];

/** The way out of a restore refused for its location (#666): `message` is in the user's language already. */
export interface RestoreToLocalResult {
  readonly ok: boolean;
  readonly message: string;
}

export type RestoreRunResult =
  | {
      readonly ok: true;
      readonly safetyBackup?: string;
      readonly previousKeptAs?: string;
      readonly projects: number;
      readonly sessions: number;
      readonly remapped?: number;
      /** Rows the backup already had that break a foreign key, restored as they were; absent when none. */
      readonly foreignKeyViolations?: number;
    }
  | {
      readonly ok: false;
      /** A storage stop code is its own reason: the backup, not the database in use, is what it speaks of. */
      readonly reason: RestoreFailureReason | DatabaseInitializationErrorCode;
      readonly busy?: RestoreBusyDetail;
      readonly dataIntact: boolean;
      readonly backendRunning: boolean;
      readonly safetyBackup?: string;
      readonly previousKeptAs?: string;
      readonly errorCode?: string;
    };
