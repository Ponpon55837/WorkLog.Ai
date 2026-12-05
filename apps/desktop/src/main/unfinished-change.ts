import { statSync } from "node:fs";
import {
  errorMessageFor,
  previewToCandidate,
  settleVerdict,
  shellMessages,
  type BackendSupervisor,
  type DatabasePreviewResult,
  type RepairActionResult,
  type RepairBusyReason,
  type SettleVerdict,
} from "@work-intelligence/desktop-core";
import { PREVIEW_STATUS_CODES } from "./approve-migration.js";
import type { BackendController } from "./backend.js";
import type { Logger } from "./log.js";
import type { RepairInfo } from "./repair-info.js";
import type { RepairSuccess } from "./repair-success.js";
import type { StorageRiskService } from "./storage-risk.js";
import type { ShellState } from "./state.js";

export interface UnfinishedChangeDeps {
  readonly state: Pick<ShellState, "waitingForDatabaseWriter" | "touch">;
  readonly supervisor: Pick<BackendSupervisor, "preview">;
  readonly storage: Pick<StorageRiskService, "classify" | "last">;
}

/** The size of the `-wal` beside a database, 0 when there is none. */
export function walBytes(databasePath: string): number {
  try {
    return statSync(`${databasePath}-wal`).size;
  } catch {
    return 0;
  }
}

/** `settleVerdict` for a database, from its storage (classified once) and the `-wal` beside it now. */
export async function verdictFor(
  storage: UnfinishedChangeDeps["storage"],
  databasePath: string,
): Promise<SettleVerdict> {
  const risk = (storage.last(databasePath) ?? (await storage.classify(databasePath))).risk;
  return settleVerdict(risk, walBytes(databasePath));
}

/**
 * A read under the file's write lock, waiting for it without a limit, which the tray says; quitting is the way out.
 * Taking the lock is what makes SQLite undo a hot journal beside the file, so it is asked only where `settleVerdict`
 * allows it.
 */
export async function settledPreview(
  deps: Pick<UnfinishedChangeDeps, "state" | "supervisor">,
  databasePath: string,
  quickCheck = false,
): Promise<DatabasePreviewResult> {
  deps.state.waitingForDatabaseWriter = true;
  deps.state.touch();
  try {
    return await deps.supervisor.preview(databasePath, quickCheck ? { quickCheck, settled: true } : { settled: true });
  } finally {
    deps.state.waitingForDatabaseWriter = false;
    deps.state.touch();
  }
}

/**
 * 「撤銷沒有完成的變更」(#677): the user, who knows whether the file was replaced by hand, asks SQLite to undo the
 * unfinished change beside `databasePath`. Refused with the verdict where the App may not; otherwise the read under the
 * write lock, which sees the file as it was before that write began. One function for the Status tab, a candidate row and
 * the first-run page.
 */
export async function undoUnfinishedChange(
  deps: UnfinishedChangeDeps,
  databasePath: string,
): Promise<{ readonly refused: Exclude<SettleVerdict, "allowed"> } | { readonly preview: DatabasePreviewResult }> {
  const verdict = await verdictFor(deps.storage, databasePath);
  if (verdict !== "allowed") return { refused: verdict };
  return { preview: await settledPreview(deps, databasePath) };
}

export interface UndoActionOptions extends UnfinishedChangeDeps {
  readonly state: UnfinishedChangeDeps["state"] & Pick<ShellState, "databasePath" | "locale" | "candidates">;
  readonly supervisor: UnfinishedChangeDeps["supervisor"] & Pick<BackendSupervisor, "running">;
  readonly backend: Pick<BackendController, "start" | "recovery">;
  readonly success: Pick<RepairSuccess, "opens" | "finish">;
  readonly info: Pick<RepairInfo, "snapshot">;
  readonly operationRunning: () => boolean;
  readonly busyReason: () => RepairBusyReason;
  readonly log: Logger;
}

/**
 * The Status tab's and the candidate rows' 「撤銷沒有完成的變更」. For the database in use, a file the App could read
 * after the undo is started as 「重試啟動」 starts it (an update it then needs is offered as usual); for a candidate,
 * the row shows what the read under the lock found.
 */
export function createUndoUnfinishedChange(
  options: UndoActionOptions,
): (candidateId: string | undefined) => Promise<RepairActionResult> {
  const { state, supervisor, backend, success, info, log } = options;
  const refusedResult = (refused: Exclude<SettleVerdict, "allowed">, candidate: boolean): RepairActionResult => {
    const messages = shellMessages(state.locale);
    const text = candidate ? messages.candidateUnfinishedChange : messages.unfinishedChange;
    return { ok: false, reason: "invalid", message: text[refused] };
  };
  return async (candidateId) => {
    if (candidateId !== undefined) {
      const entry = state.candidates.get(candidateId);
      if (!entry) return { ok: false, reason: "invalid" };
      const undone = await undoUnfinishedChange(options, entry.path);
      if ("refused" in undone) return refusedResult(undone.refused, true);
      state.candidates.setPreview(entry.id, previewToCandidate(undone.preview));
      log("[shell] the unfinished change beside a candidate database was undone at the user's request");
      return { ok: true, state: await info.snapshot() };
    }
    const databasePath = state.databasePath();
    if (databasePath === null || supervisor.running !== undefined) return { ok: false, reason: "invalid" };
    if (options.operationRunning()) return { ok: false, reason: "busy", busyReason: options.busyReason() };
    const undone = await undoUnfinishedChange(options, databasePath);
    if ("refused" in undone) return refusedResult(undone.refused, false);
    const preview = previewToCandidate(undone.preview);
    if (preview.status !== "ok") {
      return {
        ok: false,
        reason: "failed",
        errorCode: preview.errorCode ?? PREVIEW_STATUS_CODES[preview.status] ?? "REPAIR_REQUIRED",
      };
    }
    log("[shell] the unfinished change beside the database was undone at the user's request");
    // A pending automatic retry must not race this start.
    backend.recovery.cancel();
    const opensAtStart = success.opens();
    const outcome = await backend.start("restart");
    success.finish(outcome, opensAtStart);
    if (outcome.ok) return { ok: true, state: await info.snapshot() };
    if (outcome.busy) return { ok: false, reason: "busy", busyReason: options.busyReason() };
    const messages = shellMessages(state.locale);
    return {
      ok: false,
      reason: "failed",
      errorCode: outcome.code,
      upgrade: outcome.upgrade,
      message: `${messages.unfinishedChangeUndone} ${errorMessageFor(messages, outcome).title}`,
    };
  };
}
