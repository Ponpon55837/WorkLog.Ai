import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";
import { createTransferDirectory, removeTransferDirectory } from "./transfer-workspace.js";
import type { ProjectDataImportUpload } from "./routes/router.js";

/**
 * The id (32 random bytes, returned only to the uploader, never listed) is the only handle: the API has no user
 * sessions, so knowing the id is the binding.
 */

/** @internal test-only */
export const STAGED_IMPORT_TTL_MS = 30 * 60 * 1000;
/** @internal test-only */
export const MAX_STAGED_IMPORTS = 2;
const STAGED_IMPORT_TEXT: Record<404 | 409, Record<DisplayLanguage, string>> = {
  404: {
    "zh-TW": "暫存的匯入檔已過期或不存在；請重新選擇檔案。",
    "en-US": "The uploaded import file has expired or does not exist. Choose the file again.",
  },
  409: {
    "zh-TW": "匯入檔仍在處理中，請稍後再試。",
    "en-US": "Import files are still being processed. Try again later.",
  },
};
/** @internal test-only */
export const STAGED_IMPORT_NOT_FOUND_MESSAGE = STAGED_IMPORT_TEXT[404]["zh-TW"];
/** @internal test-only */
export const STAGED_IMPORT_BUSY_MESSAGE = STAGED_IMPORT_TEXT[409]["zh-TW"];

const STAGING_ID = /^[A-Za-z0-9_-]{43}$/;

export class StagedImportError extends Error {
  public constructor(public readonly statusCode: 404 | 409) {
    super(STAGED_IMPORT_TEXT[statusCode]["zh-TW"]);
    this.name = "StagedImportError";
  }

  public describe(language: DisplayLanguage): string {
    return STAGED_IMPORT_TEXT[this.statusCode][language];
  }
}

interface StagedImport {
  readonly id: string;
  readonly directory: string;
  readonly path: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  uses: number;
  /** The end of the newest preview asked for, whatever became of it. */
  previewed: Promise<unknown>;
  removed: boolean;
  timer: ReturnType<typeof setTimeout>;
}

export interface StagedImportReservation {
  readonly id: string;
  readonly path: string;
  readonly directory: string;
  readonly expiresAt: Date;
  commit(): void;
  discard(): void;
}

export class StagedImports {
  private readonly entries = new Map<string, StagedImport>();

  public constructor(
    private readonly root: string,
    private readonly now: () => number = Date.now,
    private readonly ttlMs = STAGED_IMPORT_TTL_MS,
    private readonly limit = MAX_STAGED_IMPORTS,
  ) {}

  // The upload counts toward the limit from now on, so two uploads at once cannot both pass it.
  public reserve(): StagedImportReservation {
    this.makeRoom();
    const id = randomBytes(32).toString("base64url");
    const directory = createTransferDirectory(this.root, "import");
    const createdAt = this.now();
    const entry: StagedImport = {
      id,
      directory,
      path: join(directory, "bundle.json"),
      createdAt,
      expiresAt: createdAt + this.ttlMs,
      uses: 1,
      previewed: Promise.resolve(),
      removed: false,
      timer: this.expireLater(id, this.ttlMs),
    };
    this.entries.set(id, entry);
    return {
      id,
      path: entry.path,
      directory,
      expiresAt: new Date(entry.expiresAt),
      commit: () => this.release(entry),
      discard: () => {
        this.release(entry);
        this.remove(id);
      },
    };
  }

  public async use<T>(
    id: string,
    options: unknown,
    operation: (upload: ProjectDataImportUpload) => Promise<T>,
  ): Promise<T> {
    const entry = this.find(id);
    entry.uses += 1;
    try {
      return await operation({ path: entry.path, directory: entry.directory, envelope: "bundle", options });
    } finally {
      this.release(entry);
    }
  }

  /**
   * A preview reads the whole file, and the page asks for one at each change of a choice. One at a time per file, and
   * none for a client that left while it waited: with p for one preview, the answer to the newest of any number of
   * requests comes within 2p, not one p for each.
   */
  public preview<T>(
    id: string,
    options: unknown,
    left: () => boolean,
    operation: (upload: ProjectDataImportUpload) => Promise<T>,
  ): Promise<T | undefined> {
    return this.use(id, options, (upload) => {
      const entry = this.find(id);
      const preview = entry.previewed.then(() => (left() ? undefined : operation(upload)));
      entry.previewed = preview.catch(() => undefined);
      return preview;
    });
  }

  public remove(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    clearTimeout(entry.timer);
    entry.removed = true;
    if (entry.uses === 0) removeTransferDirectory(entry.directory);
  }

  public clear(): void {
    for (const id of [...this.entries.keys()]) this.remove(id);
  }

  public get inUse(): boolean {
    return [...this.entries.values()].some((entry) => entry.uses > 0);
  }

  public get pending(): boolean {
    const at = this.now();
    return [...this.entries.values()].some((entry) => entry.uses === 0 && entry.expiresAt > at);
  }

  public get size(): number {
    return this.entries.size;
  }

  private find(id: string): StagedImport {
    const entry = STAGING_ID.test(id) ? this.entries.get(id) : undefined;
    if (!entry || entry.expiresAt <= this.now()) {
      if (entry) this.remove(id);
      throw new StagedImportError(404);
    }
    return entry;
  }

  private release(entry: StagedImport): void {
    entry.uses = Math.max(0, entry.uses - 1);
    if (entry.removed && entry.uses === 0) removeTransferDirectory(entry.directory);
  }

  private makeRoom(): void {
    for (const [id, entry] of this.entries) if (entry.expiresAt <= this.now()) this.remove(id);
    while (this.entries.size >= this.limit) {
      const idle = [...this.entries.values()]
        .filter((entry) => entry.uses === 0)
        .sort((left, right) => left.createdAt - right.createdAt)[0];
      if (!idle) throw new StagedImportError(409);
      this.remove(idle.id);
    }
  }

  private expireLater(id: string, ms: number): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => this.remove(id), ms);
    timer.unref();
    return timer;
  }
}
