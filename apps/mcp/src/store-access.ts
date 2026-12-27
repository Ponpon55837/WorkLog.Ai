import { boundedMessage } from "@work-intelligence/core";
import {
  DATABASE_UNAVAILABLE_CODES,
  DatabaseInitializationError,
  databaseUnavailableMessage,
  databaseUnavailableReason,
  DEFAULT_BUSY_TIMEOUT_MS,
  isDatabaseBusyError,
  LongWriteInProgressError,
  outwaitLongWrite,
  SAVE_WAIT_MS,
  StoredTimesNeedReadingError,
  type WorkIntelligenceStore,
  type WorkIntelligenceStoreOptions,
} from "@work-intelligence/storage";
import { PROCESS_TEXT } from "./process-text.js";
import { serverLanguage } from "./server-language.js";

export interface McpStartupFailure {
  code: string;
  message: string;
}

export type StoreResolution = { store: WorkIntelligenceStore } | { failure: McpStartupFailure };

export interface McpStoreAccessOptions {
  /** Milliseconds between two open attempts; calls in between answer the last failure without waiting. */
  retryIntervalMs?: number;
  now?: () => number;
  onFailure?: (failure: McpStartupFailure) => void;
}

// Failures the owner can clear without restarting the Agent; every other startup failure stays until restart.
const TRANSIENT_STARTUP_CODES: ReadonlySet<string> = new Set([
  ...Object.values(DATABASE_UNAVAILABLE_CODES),
  // Cleared in the desktop App (undo or restore) while the Agent stays open.
  "DATABASE_NEEDS_RECOVERY",
]);
const DEFAULT_RETRY_INTERVAL_MS = 1000;

/**
 * What the Agent is told of a failed start, in every instructions text and tool answer. A database that is unavailable
 * for now has the code of that reason whatever error said so, and is tried again. The stored times an upgrade cannot keep
 * arrive as a count and a pointer to the terminal command that lists them (`summary`); any other message passes
 * `boundedMessage`, so the size never follows what the database holds.
 */
function classifyStartupFailure(error: unknown): McpStartupFailure {
  const reason = databaseUnavailableReason(error);
  if (error instanceof DatabaseInitializationError) {
    const message =
      error.cause instanceof StoredTimesNeedReadingError ? error.cause.summary : boundedMessage(error.message);
    return { code: reason ? DATABASE_UNAVAILABLE_CODES[reason] : error.code, message };
  }
  if (reason) return { code: DATABASE_UNAVAILABLE_CODES[reason], message: databaseUnavailableMessage(reason, error) };
  return { code: "DATABASE_INITIALIZATION_FAILED", message: PROCESS_TEXT.databaseUnopenable[serverLanguage()]() };
}

export function isTransientStartupFailure(failure: McpStartupFailure): boolean {
  return TRANSIENT_STARTUP_CODES.has(failure.code);
}

/**
 * One open attempt at the start, which waits for nothing: a client gives up a server that is slow to start. Then a call
 * opens it, waiting out an announced long write as a save does, or once more for the 5 s of any other lock. For one retry
 * interval after a call failed the others answer with its failure, so those that queued behind it do not each wait too.
 */
export class McpStoreAccess {
  private store: WorkIntelligenceStore | undefined;
  private failure: McpStartupFailure | undefined;
  private lastFailureAt = -Infinity;
  private readonly retryIntervalMs: number;
  private readonly now: () => number;

  public constructor(
    private readonly databasePath: string,
    private readonly open: (
      opening: Pick<WorkIntelligenceStoreOptions, "lockTimeoutMs" | "deferUpgrade">,
    ) => WorkIntelligenceStore,
    private readonly options: McpStoreAccessOptions = {},
  ) {
    this.retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS;
    this.now = options.now ?? Date.now;
    try {
      // An upgrade takes as long as the data is large.
      this.store = open({ lockTimeoutMs: 0, deferUpgrade: true });
    } catch (error) {
      this.fail(error);
    }
  }

  public get startupFailure(): McpStartupFailure | undefined {
    return this.failure;
  }

  /** The store, opened by `deadline` (`performance.now()`), and one wait of a connection after it, at the latest. */
  public async resolve(deadline = performance.now() + SAVE_WAIT_MS): Promise<StoreResolution> {
    if (this.mayOpen()) {
      try {
        await outwaitLongWrite(this.databasePath, deadline, () => this.openOnce(0));
      } catch (error) {
        this.settle(error);
      }
    }
    return this.store ? { store: this.store } : { failure: this.failure! };
  }

  public close(): void {
    this.store?.close();
    this.store = undefined;
  }

  private mayOpen(): boolean {
    return (
      !this.store && isTransientStartupFailure(this.failure!) && this.now() - this.lastFailureAt >= this.retryIntervalMs
    );
  }

  /**
   * After an open failed with `error`: a lock nobody announced is waited for as a connection does, and any other failure
   * is the answer. In one step, so of the calls one lock holds up only the first waits.
   */
  private settle(error: unknown): void {
    if (!this.mayOpen()) return;
    try {
      if (error instanceof LongWriteInProgressError || !isDatabaseBusyError(error)) throw error;
      this.openOnce(DEFAULT_BUSY_TIMEOUT_MS);
    } catch (last) {
      this.fail(last);
      this.lastFailureAt = this.now();
    }
  }

  /** Another call may have opened it while this one waited. */
  private openOnce(lockTimeoutMs: number): void {
    this.store ??= this.open({ lockTimeoutMs });
    this.failure = undefined;
  }

  private fail(error: unknown): void {
    this.failure = classifyStartupFailure(error);
    this.options.onFailure?.(this.failure);
  }
}
