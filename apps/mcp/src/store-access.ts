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

/** At most one open attempt per call and per retry interval, so a burst of calls against a locked database does not queue a burst of opens. */
export class McpStoreAccess {
  private store: WorkIntelligenceStore | undefined;
  private failure: McpStartupFailure | undefined;
  private lastAttemptAt = 0;
  private readonly retryIntervalMs: number;
  private readonly now: () => number;

  public constructor(
    private readonly open: () => WorkIntelligenceStore,
    private readonly options: McpStoreAccessOptions = {},
  ) {
    this.retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS;
    this.now = options.now ?? Date.now;
    this.attempt();
  }

  public get startupFailure(): McpStartupFailure | undefined {
    return this.failure;
  }

  public resolve(): StoreResolution {
    if (this.store) return { store: this.store };
    const failure = this.failure!;
    if (isTransientStartupFailure(failure) && this.now() - this.lastAttemptAt >= this.retryIntervalMs) {
      this.attempt();
    }
    return this.store ? { store: this.store } : { failure: this.failure! };
  }

  public close(): void {
    this.store?.close();
    this.store = undefined;
  }

  private attempt(): void {
    this.lastAttemptAt = this.now();
    try {
      this.store = this.open();
      this.failure = undefined;
    } catch (error) {
      this.failure = classifyStartupFailure(error);
      this.options.onFailure?.(this.failure);
    }
  }
}
