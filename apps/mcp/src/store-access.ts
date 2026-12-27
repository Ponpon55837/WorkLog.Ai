import { boundedMessage } from "@work-intelligence/core";
import {
  DatabaseInitializationError,
  StoredTimesNeedReadingError,
  withWaitDeadline,
  type WorkIntelligenceStore,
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
  "DATABASE_BUSY",
  "DATABASE_READ_ONLY",
  "DATABASE_DISK_FULL",
  // Cleared in the desktop App (undo or restore) while the Agent stays open.
  "DATABASE_NEEDS_RECOVERY",
]);
const DEFAULT_RETRY_INTERVAL_MS = 1000;

/**
 * What the Agent is told of a failed start, in every instructions text and tool answer. The stored times an upgrade
 * cannot keep arrive as a count and a pointer to the terminal command that lists them (`summary`); any other message
 * passes `boundedMessage`, so the size never follows what the database holds.
 */
function classifyStartupFailure(error: unknown): McpStartupFailure {
  if (!(error instanceof DatabaseInitializationError)) {
    return { code: "DATABASE_INITIALIZATION_FAILED", message: PROCESS_TEXT.databaseUnopenable[serverLanguage()]() };
  }
  const message =
    error.cause instanceof StoredTimesNeedReadingError ? error.cause.summary : boundedMessage(error.message);
  return { code: error.code, message };
}

export function isTransientStartupFailure(failure: McpStartupFailure): boolean {
  return TRANSIENT_STARTUP_CODES.has(failure.code);
}

/**
 * One open attempt at the start, which waits for nothing: a client gives up a server that is slow to start. Then at most
 * one per call and per retry interval, counted from the end of the attempt, so the calls that queued behind one that
 * waited for a long write answer with it instead of each waiting as long.
 */
export class McpStoreAccess {
  private store: WorkIntelligenceStore | undefined;
  private failure: McpStartupFailure | undefined;
  private lastAttemptAt = -Infinity;
  private readonly retryIntervalMs: number;
  private readonly now: () => number;

  public constructor(
    /** `atStart` attempts are not to upgrade the file either: that takes as long as the data is large. */
    private readonly open: (atStart: boolean) => WorkIntelligenceStore,
    private readonly options: McpStoreAccessOptions = {},
  ) {
    this.retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS;
    this.now = options.now ?? Date.now;
    withWaitDeadline(0, () => this.attempt(true));
  }

  public get startupFailure(): McpStartupFailure | undefined {
    return this.failure;
  }

  public resolve(): StoreResolution {
    if (this.store) return { store: this.store };
    const failure = this.failure!;
    if (isTransientStartupFailure(failure) && this.now() - this.lastAttemptAt >= this.retryIntervalMs) {
      this.attempt(false);
      this.lastAttemptAt = this.now();
    }
    return this.store ? { store: this.store } : { failure: this.failure! };
  }

  public close(): void {
    this.store?.close();
    this.store = undefined;
  }

  private attempt(atStart: boolean): void {
    try {
      this.store = this.open(atStart);
      this.failure = undefined;
    } catch (error) {
      this.failure = classifyStartupFailure(error);
      this.options.onFailure?.(this.failure);
    }
  }
}
