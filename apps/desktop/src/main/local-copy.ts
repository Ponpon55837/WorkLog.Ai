import { randomUUID } from "node:crypto";
import { stat, statfs } from "node:fs/promises";
import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { dialog } from "electron";
import { SQLITE_SIDE_FILE_SUFFIXES } from "@work-intelligence/shared/database-path";
import {
  COPY_FILE_DETAIL,
  copyFailureCode,
  errorMessageFor,
  formatMessage,
  isPositiveRisk,
  runCopyToLocal,
  setupMessages,
  shellMessages,
  upgradeAllowedAt,
  type BackendSupervisor,
  type CopyToLocalResult,
  type OperationJournal,
  type RepairActionResult,
  type RestartOutcome,
} from "@work-intelligence/desktop-core";
import type { DesktopCopyResultMessage, DesktopDatabaseIdentity } from "@work-intelligence/schema";
import type { BackendController } from "./backend.js";
import type { Logger } from "./log.js";
import type { RepairInfo } from "./repair-info.js";
import type { RepairSuccess } from "./repair-success.js";
import type { StorageRiskService } from "./storage-risk.js";
import type { RepairWindow } from "./repair-window.js";
import { defaultSettings } from "./settings.js";
import type { ShellState } from "./state.js";

/**
 * What a writer did: the copy's reply. `kept`: the file it wrote stays, though the App does not switch to it.
 * `unanswered`: no verdict came, so a file may be at the target and nothing says which one.
 */
interface WrittenCopy {
  readonly result: DesktopCopyResultMessage;
  readonly kept?: boolean;
  readonly unanswered?: boolean;
}

/** Writes the new database `target` from `source`. `upgradeAllowedAt` was judged for `target` right before the call. */
export type CopyWriter = (request: {
  readonly source: string;
  readonly target: string;
  readonly upgradeAllowedAt: string;
}) => Promise<WrittenCopy>;

interface CopyConfirmText {
  readonly message: string;
  readonly detail: string;
  readonly yes: string;
  readonly no: string;
}

export interface CopyRunnerOptions {
  readonly state: ShellState;
  readonly window: RepairWindow;
  readonly backend: BackendController;
  readonly supervisor: BackendSupervisor;
  readonly storage: Pick<StorageRiskService, "classify">;
  /** How the new file is written; without it, a consistent copy of the source. */
  readonly write?: CopyWriter;
  readonly confirmText?: CopyConfirmText;
  readonly prepareRuntime: () => Promise<unknown>;
  readonly autoConfirm: boolean;
  readonly journal: OperationJournal;
  readonly log: Logger;
}

export interface LocalCopyOptions {
  readonly state: ShellState;
  readonly info: RepairInfo;
  readonly backend: BackendController;
  readonly supervisor: BackendSupervisor;
  readonly success: RepairSuccess;
  readonly stopForCopy: () => Promise<boolean>;
  readonly log: Logger;
}

interface CopyAndSwitchRequest {
  readonly source: string;
  readonly runner: CopyRunner;
  /** The source is the database in use: its backend is stopped first, so nothing written after the snapshot is left out. */
  readonly stopFirst: boolean;
  /** What to do with a copy kept to be repaired; `{copy}` is its path. */
  readonly keptText: string;
  readonly switched?: () => void;
}

/** Makes the new local database and switches the App to it, or leaves the App on the database it had. */
export type CopyAndSwitch = (request: CopyAndSwitchRequest) => Promise<RepairActionResult>;

export type CopySwitch = (
  target: string,
  identity: DesktopDatabaseIdentity,
  /** Whether a database may be upgraded at `target`, judged right before this call (#666). */
  allowSchemaMigration: boolean,
) => Promise<RestartOutcome>;

/**
 * `keptCopy`: the copy holds times this version cannot keep, so it stays, not upgraded, to be repaired (#666 M-4).
 * `leftCopy`: a file that may still be there although the App did not switch to it; the user is told of it.
 */
type CopyRunnerResult = CopyToLocalResult & { readonly keptCopy?: string; readonly leftCopy?: string };

export type CopyRunner = (
  source: string,
  switchTo: CopySwitch,
  beforeCopy?: () => Promise<void>,
) => Promise<CopyRunnerResult>;

const COPY_BASE_NAME = "work-intelligence-local";

/** @internal test-only */
/** Anything at the name counts, a link to nothing too: publishing there would be refused. */
function somethingAt(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

export function uniqueCopyTarget(directory: string, exists: (path: string) => boolean = somethingAt): string {
  for (let index = 1; ; index += 1) {
    const name = index === 1 ? `${COPY_BASE_NAME}.sqlite` : `${COPY_BASE_NAME}-${index}.sqlite`;
    const candidate = join(directory, name);
    // A leftover side file would be applied to the copy written under this name, so every name of the set must be free.
    if (["", ...SQLITE_SIDE_FILE_SUFFIXES].every((suffix) => !exists(`${candidate}${suffix}`))) return candidate;
  }
}

async function sizeOf(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

const FAILED: DesktopCopyResultMessage = { type: "copy-result", status: "failed" };
/** The backend's code for an upgrade that stopped, before any change, at times it cannot keep. */
const TIMES_UNREADABLE = "SCHEMA_TIMES_UNREADABLE";

/** The plain writer: a consistent copy, made in a preview child. */
export function copyWriter(supervisor: BackendSupervisor): CopyWriter {
  return async ({ source, target }) => {
    const copied = await supervisor.copyDatabase(source, target);
    // A preview child that could not run is a failed copy; its detail stays out of the page.
    if (copied.outcome === "checked") return { result: copied.result };
    return { result: FAILED, unanswered: copied.outcome === "unknown" };
  };
}

/** The copy sequence with its Electron and file-system effects (confirmation, sizes, free space, the child that copies). */
export function createCopyRunner(options: CopyRunnerOptions): CopyRunner {
  const { state, backend, supervisor, storage, journal, log } = options;
  const write = options.write ?? copyWriter(supervisor);
  const directory = dirname(defaultSettings().desired.databasePath);
  return async (source, switchTo, beforeCopy) => {
    const text = setupMessages(state.locale);
    /** The target stopped being a place to upgrade at after the first judgement (#666 M-2). */
    let refused = false;
    let keptCopy: string | undefined;
    let leftCopy: string | undefined;

    // Only the file whose identity came back, and only one no start was verified on. In a preview child, under the
    // database name's lock (#659 M-r2): this process never loads SQLite.
    async function removeMade(target: string, identity: DesktopDatabaseIdentity): Promise<void> {
      if (!backend.served(target)) {
        const removal = await supervisor.removeDatabase(target, identity).catch(() => "failed" as const);
        if (removal === "removed" || removal === "absent") return;
        log(`[shell] copy to local disk: the new file was not removed (${removal})`);
      }
      leftCopy = target;
    }

    async function allowedAt(target: string): Promise<string | null> {
      const name = await upgradeAllowedAt(target, storage.classify);
      if (name === null) refused = true;
      return name;
    }

    /** The journal record of this copy, written before the first byte is copied (L-10). */
    let copyOperationId: string | null = null;
    const result = await runCopyToLocal({
      // A copy made beside a risk is no safer than the original: the target folder is classified, and none/unknown go on.
      targetFolderRisky: async () => isPositiveRisk((await storage.classify(uniqueCopyTarget(directory))).risk),
      confirm: async () => {
        const confirmed = await confirmCopy(options, text);
        // Only a confirmed copy takes over: a cancelled dialog leaves a pending automatic retry alone. While the copy
        // runs, that retry must not start the old database.
        if (confirmed) backend.recovery.cancel();
        return confirmed;
      },
      sourceBytes: async () => ({ database: await sizeOf(source), wal: await sizeOf(`${source}-wal`) }),
      freeBytes: async () => {
        try {
          const { bavail, bsize } = await statfs(directory);
          return Number(bavail) * Number(bsize);
        } catch {
          // The volume of a folder that does not exist yet is the nearest existing parent's; the copy tries anyway.
          return undefined;
        }
      },
      chooseTarget: async () => uniqueCopyTarget(directory),
      prepareRuntime: options.prepareRuntime,
      copyDatabase: async (target) => {
        // Journaled first: a crash from here until the settings name the copy leaves a record, and the next start closes it
        // and names the file left. A journal that cannot be written fails the copy before anything is copied.
        copyOperationId = randomUUID();
        await journal.begin({
          operationId: copyOperationId,
          kind: "change-db",
          previousOwner: state.owner,
          details: { [COPY_FILE_DETAIL]: target },
        });
        try {
          await beforeCopy?.();
        } catch {
          return FAILED;
        }
        // The dialog and the stop took time: judged again for the write, and once more for the start.
        const name = await allowedAt(target);
        if (name === null) return FAILED;
        const written = await write({ source, target, upgradeAllowedAt: name }).catch((): WrittenCopy => ({
          result: FAILED,
          unanswered: true,
        }));
        const { result: copy, kept, unanswered } = written;
        if (kept) keptCopy = target;
        // No verdict, or a file with no identity: nothing says the file there is ours, so it stays and is told of. A
        // failure the writer did answer left nothing of this run's at the target.
        else if (unanswered || (copy.status === "ok" && !copy.identity)) leftCopy = target;
        return copy;
      },
      switchTo: async (target, identity) => {
        const allowSchemaMigration = (await allowedAt(target)) !== null;
        if (!allowSchemaMigration) return { ok: false, code: copyFailureCode("target-risky") };
        const outcome = await switchTo(target, identity, allowSchemaMigration);
        if (!outcome.ok && !outcome.busy && outcome.code === TIMES_UNREADABLE) keptCopy = target;
        return outcome;
      },
      removeCopy: async (target, identity) => {
        if (keptCopy === undefined) await removeMade(target, identity);
      },
      log,
    });
    const closing: string | null = copyOperationId;
    if (closing !== null) {
      // Closed whatever happened to the file: a later start deletes nothing, so a record left open would only repeat
      // what this run says.
      await journal
        .finish(closing, result.ok ? "completed" : "failed", result.ok ? {} : { error: "the copy was not switched to" })
        .catch((error: unknown) =>
          log(
            `[shell] copy to local disk: the journal record was not closed (${error instanceof Error ? error.name : "unknown error"})`,
          ),
        );
    }
    const left = leftCopy === undefined ? {} : { leftCopy };
    if (refused) {
      const errorCode = copyFailureCode("target-risky");
      return { ok: false, reason: "failed", failure: "target-risky", errorCode, ...left };
    }
    return { ...result, ...(keptCopy === undefined ? {} : { keptCopy }), ...left };
  };
}

async function confirmCopy(options: CopyRunnerOptions, text: ReturnType<typeof setupMessages>): Promise<boolean> {
  if (options.autoConfirm) return true;
  const owner = options.window.window();
  const words = options.confirmText ?? {
    message: text.copyConfirmMessage,
    detail: text.copyConfirmDetail,
    yes: text.copyConfirmYes,
    no: text.copyConfirmNo,
  };
  const box = {
    type: "question" as const,
    message: words.message,
    detail: words.detail,
    buttons: [words.yes, words.no],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  const { response } = owner ? await dialog.showMessageBox(owner, box) : await dialog.showMessageBox(box);
  return response === 0;
}

export function createCopyAndSwitch(options: LocalCopyOptions): CopyAndSwitch {
  const { state, info, backend, supervisor, success, log } = options;

  return async ({ source, runner, stopFirst, keptText, switched }) => {
    const text = setupMessages(state.locale);
    const opensAtStart = success.opens();
    /** The backend served before the copy: a failed or refused copy must not leave the App without it. */
    const wasRunning = supervisor.running !== undefined;

    async function restorePrevious(): Promise<boolean> {
      if (!wasRunning || supervisor.running !== undefined) return false;
      const restored = await backend.start("restart").catch(() => ({ ok: false as const, code: "REPAIR_REQUIRED" }));
      if (restored.ok) backend.presenter().clear();
      return restored.ok;
    }

    const result = await runner(
      source,
      async (target, identity, allowSchemaMigration) => {
        return backend.start("change-db", {
          databasePath: target,
          expectedIdentity: identity,
          // The click was the consent to update the copy; where it is was judged right before this call.
          allowSchemaMigration,
        });
      },
      async () => {
        if (stopFirst && wasRunning && !(await options.stopForCopy()))
          throw new Error("the backend could not be stopped");
      },
    );
    if (result.ok) {
      switched?.();
      success.finish({ ok: true }, opensAtStart);
      return { ok: true, state: await info.snapshot() };
    }
    const left =
      result.leftCopy === undefined ? undefined : formatMessage(text.copyLeftBehind, { copy: result.leftCopy });
    const told = (message: string): string => (left === undefined ? message : `${message} ${left}`);
    if (result.reason !== "failed") {
      await restorePrevious();
      return { ok: false, reason: result.reason, ...(left === undefined ? {} : { message: left }) };
    }
    const kept = result.keptCopy === undefined ? undefined : formatMessage(keptText, { copy: result.keptCopy });
    if (result.backend === undefined) {
      await restorePrevious();
      return {
        ok: false,
        reason: "failed",
        errorCode: result.errorCode,
        message: told(kept ?? text.copyErrors[result.failure]),
      };
    }
    // The start on the copy failed: its real code is recorded and shown, as for a failed 「改用這個資料庫」, together with
    // the reassurance that the settings and the original are unchanged.
    success.finish({ ok: false, ...result.backend }, opensAtStart);
    const title = errorMessageFor(shellMessages(state.locale), result.backend).title;
    // "The copy was removed" is only true when nothing is left to name.
    const message = told(kept ?? (left === undefined ? `${title} ${text.copyErrors["start-failed"]}` : title));
    // The failed switch stopped a backend that was serving: it serves its own database again, if it can.
    if (await restorePrevious()) {
      log("[shell] copy to local disk: the previous database is serving again");
      return { ok: false, reason: "failed", errorCode: result.backend.code, message };
    }
    backend.presenter().present(result.backend);
    return { ok: false, reason: "failed", errorCode: result.backend.code, message };
  };
}

/**
 * 「複製到本機磁碟並改用」 (DT-08) for the repair page: the source is a browsed candidate, or (no id) the App's own database.
 */
export function createLocalCopy(
  options: LocalCopyOptions & { readonly runner: CopyRunner },
): (candidateId: string | undefined) => Promise<RepairActionResult> {
  const { state, runner } = options;
  const copyAndSwitch = createCopyAndSwitch(options);
  return async (candidateId) => {
    const source = candidateId === undefined ? state.databasePath() : (state.candidates.get(candidateId)?.path ?? null);
    if (source === null) return { ok: false, reason: "invalid" };
    return copyAndSwitch({
      source,
      runner,
      stopFirst: candidateId === undefined,
      keptText: setupMessages(state.locale).copyKeptForRepair,
      switched: () => {
        if (candidateId !== undefined) state.candidates.remove(candidateId);
      },
    });
  };
}
