import type { StorageRisk, StorageRiskResult } from "./storage-risk.js";

export type StoragePolicyRisk = Exclude<StorageRisk, "none">;

export interface StoragePolicy {
  readonly refused: boolean;
  readonly needsConsent: boolean;
  readonly migrationBlocked: boolean;
  readonly note: boolean;
  /**
   * A hot journal beside a file here may have been left by another computer or by the sync tool, so the App never lets
   * SQLite undo it here (#677).
   */
  readonly settleBlocked: boolean;
}

const POLICY: Readonly<Record<StorageRisk, StoragePolicy>> = {
  none: { refused: false, needsConsent: false, migrationBlocked: false, note: false, settleBlocked: false },
  network: { refused: true, needsConsent: false, migrationBlocked: true, note: true, settleBlocked: true },
  removable: { refused: false, needsConsent: true, migrationBlocked: true, note: true, settleBlocked: false },
  "cloud-sync": { refused: false, needsConsent: true, migrationBlocked: true, note: true, settleBlocked: true },
  "hard-link": { refused: false, needsConsent: true, migrationBlocked: true, note: true, settleBlocked: false },
  unknown: { refused: false, needsConsent: false, migrationBlocked: false, note: true, settleBlocked: false },
};

export function storagePolicy(risk: StorageRisk | undefined): StoragePolicy {
  return POLICY[risk ?? "none"];
}

export function isPositiveRisk(risk: StorageRisk | undefined): boolean {
  return storagePolicy(risk).migrationBlocked;
}

export function needsStorageConsent(risk: StorageRisk | undefined, chosenByUser: boolean): boolean {
  if (storagePolicy(risk).needsConsent) return true;
  return risk === "unknown" && !chosenByUser;
}

export function allowMigrationFor(needsMigration: boolean, risk: StorageRisk | undefined): boolean {
  return needsMigration && !storagePolicy(risk).migrationBlocked;
}

export function storageBlocksUse(risk: StorageRisk | undefined, needsMigration: boolean): boolean {
  const policy = storagePolicy(risk);
  return policy.refused || (needsMigration && policy.migrationBlocked);
}

export function storageRiskFact(
  result: Pick<StorageRiskResult, "risk"> | undefined,
): { risk: StoragePolicyRisk; migrationBlocked: boolean } | undefined {
  if (!result || result.risk === "none") return undefined;
  return { risk: result.risk, migrationBlocked: storagePolicy(result.risk).migrationBlocked };
}

/**
 * Whether the App may let SQLite undo a hot rollback journal beside a database (#677), the one predicate every path that
 * does it asks: `location` where the storage forbids it, `wal` when a non-empty `-wal` is beside the file too (SQLite
 * never leaves both, so that journal is not this file's), otherwise `allowed`. The App has no way to tell from the bytes
 * whose journal it is; who may decide is the App for its own interrupted operation and otherwise the user.
 */
export type SettleVerdict = "allowed" | "location" | "wal";

export function settleVerdict(risk: StorageRisk | undefined, walBytes: number): SettleVerdict {
  if (storagePolicy(risk).settleBlocked) return "location";
  return walBytes > 0 ? "wal" : "allowed";
}
