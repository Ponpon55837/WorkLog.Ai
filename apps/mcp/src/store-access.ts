import { boundedMessage } from "@work-intelligence/core";
import {
  DatabaseInitializationError,
  StoredTimesNeedReadingError,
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
  /** Milliseconds from a failed open to the next attempt; calls in between answer that failure without waiting. */
  retryIntervalMs?: number;
  now?: () => number;
  onFailure?: (failure: McpStartupFailure) => void;
}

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
  // A newer database stays newer for this process's code, so updating alone does not clear it.
  return error.code === "DATABASE_SCHEMA_VERSION_TOO_NEW"
    ? { code: error.code, message: `${message} ${PROCESS_TEXT.reconnectAfterUpdate[serverLanguage()]()}` }
    : { code: error.code, message };
}

/**
 * Opens the database at the first call that needs it, so connecting never waits on an upgrade. After a failed open the
 * next attempt comes at least one retry interval after that one ended, so a burst of calls does not queue a burst of opens.
 */
export class McpStoreAccess {
  private store: WorkIntelligenceStore | undefined;
  private failure: McpStartupFailure | undefined;
  private failedAt = 0;
  private readonly retryIntervalMs: number;
  private readonly now: () => number;

  public constructor(
    private readonly open: () => WorkIntelligenceStore,
    private readonly options: McpStoreAccessOptions = {},
  ) {
    this.retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS;
    this.now = options.now ?? Date.now;
  }

  public resolve(): StoreResolution {
    if (this.store) return { store: this.store };
    if (this.failure && this.now() - this.failedAt < this.retryIntervalMs) return { failure: this.failure };
    try {
      this.store = this.open();
      return { store: this.store };
    } catch (error) {
      this.failure = classifyStartupFailure(error);
      this.failedAt = this.now();
      this.options.onFailure?.(this.failure);
      return { failure: this.failure };
    }
  }

  public close(): void {
    this.store?.close();
    this.store = undefined;
  }
}
