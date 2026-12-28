import { boundedMessage } from "@work-intelligence/core";
import {
  DATABASE_UNAVAILABLE_CODES,
  DatabaseInitializationError,
  databaseUnavailableMessage,
  databaseUnavailableReason,
  isDatabaseBusyError,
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
  /** Least milliseconds from a failed open to the next attempt; a longer attempt is waited out for as long as it took. */
  retryIntervalMs?: number;
  /** Never the wall clock: one set back would hold the next attempt off for as long as it was moved. */
  now?: () => number;
  onFailure?: (failure: McpStartupFailure) => void;
}

const DEFAULT_RETRY_INTERVAL_MS = 1000;

/**
 * What the Agent is told of a failed open, in every tool answer. A database that is unavailable for now has the code of
 * that reason whatever error said so. The stored times an upgrade cannot keep arrive as a count and a pointer to the
 * terminal command that lists them (`summary`); any other message passes `boundedMessage`, so the size never follows what
 * the database holds.
 */
function classifyStartupFailure(error: unknown): McpStartupFailure {
  const reason = databaseUnavailableReason(error);
  if (error instanceof DatabaseInitializationError) {
    const code = reason ? DATABASE_UNAVAILABLE_CODES[reason] : error.code;
    const message =
      error.cause instanceof StoredTimesNeedReadingError ? error.cause.summary : boundedMessage(error.message);
    // A newer database stays newer for this process's code, so updating alone does not clear it.
    return code === "DATABASE_SCHEMA_VERSION_TOO_NEW"
      ? { code, message: `${message} ${PROCESS_TEXT.reconnectAfterUpdate[serverLanguage()]()}` }
      : { code, message };
  }
  if (reason) return { code: DATABASE_UNAVAILABLE_CODES[reason], message: databaseUnavailableMessage(reason, error) };
  return { code: "DATABASE_INITIALIZATION_FAILED", message: PROCESS_TEXT.databaseUnopenable[serverLanguage()]() };
}

/**
 * Opens the database at the first call that needs it, so connecting never waits on an upgrade. A call waits out an
 * announced long write as a save does, or once for the 5 s of any other lock. After a failed open the next attempt waits
 * from its end as long as it held the process, at least one retry interval: failing opens hold it at most half the time,
 * and queued calls do not each run one. Calls in between answer that failure at once.
 */
export class McpStoreAccess {
  private store: WorkIntelligenceStore | undefined;
  private failed: { readonly error: unknown; readonly failure: McpStartupFailure } | undefined;
  private retryAt = 0;
  private readonly retryIntervalMs: number;
  private readonly now: () => number;

  public constructor(
    private readonly databasePath: string,
    private readonly open: (opening: Pick<WorkIntelligenceStoreOptions, "lockTimeoutMs">) => WorkIntelligenceStore,
    private readonly options: McpStoreAccessOptions = {},
  ) {
    this.retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS;
    this.now = options.now ?? (() => performance.now());
  }

  /** The store, opened by `deadline` (`performance.now()`), and one wait of a connection after it, at the latest. */
  public async resolve(deadline = performance.now() + SAVE_WAIT_MS): Promise<StoreResolution> {
    if (this.store) return { store: this.store };
    if (this.failed && this.now() < this.retryAt) return { failure: this.failed.failure };
    try {
      await outwaitLongWrite(this.databasePath, deadline, (waitMs) => this.openOnce(waitMs));
    } catch (error) {
      if (error !== this.failed?.error) this.fail(error, 0);
    }
    return this.store ? { store: this.store } : { failure: this.failed!.failure };
  }

  public close(): void {
    this.store?.close();
    this.store = undefined;
  }

  /** Another call may have opened it, or failed to, while this one waited. */
  private openOnce(lockTimeoutMs: number): void {
    if (this.store) return;
    if (this.failed && this.now() < this.retryAt) throw this.failed.error;
    const startedAt = this.now();
    try {
      this.store = this.open({ lockTimeoutMs });
    } catch (error) {
      // Busy without a wait is no failure yet: this call still waits for the writer.
      if (lockTimeoutMs > 0 || !isDatabaseBusyError(error)) this.fail(error, this.now() - startedAt);
      throw error;
    }
  }

  private fail(error: unknown, heldMs: number): void {
    this.failed = { error, failure: classifyStartupFailure(error) };
    this.retryAt = this.now() + Math.max(this.retryIntervalMs, heldMs);
    this.options.onFailure?.(this.failed.failure);
  }
}
