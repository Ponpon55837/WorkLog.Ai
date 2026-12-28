import { mkdir } from "node:fs/promises";
import { basename, dirname } from "node:path";
import {
  busyText,
  copyStatusOfRestore,
  formatMessage,
  restoreFailureOf,
  restoreMessages,
  runFailureText,
  withRestoredViolations,
  type DatabaseRestoreOutcome,
  type RestoreFailureReason,
  type RestoreToLocalResult,
} from "@work-intelligence/desktop-core";
import type { DatabaseInitializationErrorCode, DesktopCopyResultMessage } from "@work-intelligence/schema";
import {
  copyWriter,
  createCopyRunner,
  type CopyAndSwitch,
  type CopyRunnerOptions,
  type CopyWriter,
} from "./local-copy.js";

/** The backup, and how the confirmation names it. */
interface BackupToLocal {
  readonly path: string;
  readonly time: string;
  readonly size: string;
}

export type RestoreToLocal = (backup: BackupToLocal) => Promise<RestoreToLocalResult>;

/** The reasons that speak of the place or the run, not of the backup: the copy's own words fit them. */
const NOT_OF_THE_BACKUP: ReadonlySet<RestoreFailureReason | DatabaseInitializationErrorCode> = new Set([
  "agents-running",
  "locked",
  "no-space",
  "same-file",
  "migration-blocked-by-storage",
  "failed",
  "outcome-unknown",
]);

function reply(status: DesktopCopyResultMessage["status"]): DesktopCopyResultMessage {
  return { type: "copy-result", status };
}

/**
 * The way out of a restore refused for its location (#666): the same restore with another destination, a new file in
 * the App's own data folder, run as 「複製到本機磁碟並改用」 is (confirmation, space, journal, switch) with only the write
 * replaced. A restore and not a copy of the backup: a copy keeps the backup's `database_id`, and a page opened before
 * could then save over newer data unnoticed.
 */
export function createRestoreToLocal(
  options: Omit<CopyRunnerOptions, "write" | "confirmText"> & { readonly copyAndSwitch: CopyAndSwitch },
): RestoreToLocal {
  const { state, supervisor, copyAndSwitch } = options;
  const copyAsItIs = copyWriter(supervisor);

  return async (backup) => {
    const text = restoreMessages(state.locale);
    let restored: DatabaseRestoreOutcome | undefined;
    let kept = false;
    let file = "";

    const write: CopyWriter = async (request) => {
      const { target } = request;
      file = basename(target);
      // A restore makes no folder, and an App first set up on another database may never have made its own.
      try {
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      } catch {
        // Nothing was sent to a child, so this is an answered failure: no file can be at the target.
        return { result: reply("failed") };
      }
      restored = await supervisor.restoreDatabase({
        source: backup.path,
        databasePath: target,
        upgradeAllowedAt: request.upgradeAllowedAt,
        // A restore would put a file it found there aside; here the name has to be new, as for a copy.
        targetMustBeNew: true,
      });
      if (restoreFailureOf(restored) === "DATABASE_UNREADABLE_TIMES") {
        // No local folder makes this upgrade possible: the backup is copied as it is, for its times to be repaired.
        const copied = await copyAsItIs(request);
        kept = copied.result.status === "ok";
        // The copy's file may be there: its name is told, not only why the backup was refused.
        if (copied.unanswered) restored = undefined;
        return kept ? { result: reply("failed"), kept } : copied;
      }
      // Sent and never answered: the new file may be there.
      if (restored.outcome === "unknown") return { result: reply("failed"), unanswered: true };
      const status = copyStatusOfRestore(restored);
      if (status !== "ok") return { result: reply(status) };
      const identity = restored.outcome === "checked" ? restored.result.identity : undefined;
      return { result: identity ? { ...reply("ok"), identity } : reply("ok") };
    };

    const result = await copyAndSwitch({
      source: backup.path,
      runner: createCopyRunner({
        ...options,
        write,
        confirmText: {
          message: text.toLocalConfirmMessage,
          detail: formatMessage(text.toLocalConfirmDetail, { time: backup.time, size: backup.size }),
          yes: text.confirmButton,
          no: text.cancelButton,
        },
      }),
      stopFirst: false,
      keptText: text.toLocalKept,
    });
    const counts = restored?.outcome === "checked" ? restored.result : undefined;
    if (result.ok) {
      const values = { file, projects: String(counts?.projects ?? 0), sessions: String(counts?.sessions ?? 0) };
      const done = formatMessage(text.toLocalDone, values);
      return { ok: true, message: withRestoredViolations(text, done, counts?.foreignKeyViolations) };
    }
    if (result.reason === "cancelled") return { ok: false, message: text.cancelled };
    if (result.reason === "busy") {
      return { ok: false, message: [busyText(text, undefined), result.message].filter(Boolean).join(" ") };
    }
    const reason = restored === undefined || kept ? null : restoreFailureOf(restored);
    if (reason !== null && !NOT_OF_THE_BACKUP.has(reason)) {
      const backendRunning = supervisor.running !== undefined;
      return { ok: false, message: runFailureText(text, { ok: false, reason, dataIntact: true, backendRunning }) };
    }
    return { ok: false, message: result.message ?? text.failed };
  };
}
