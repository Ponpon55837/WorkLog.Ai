import { BackupExportStore, type BackupRetentionOptions } from "@work-intelligence/storage/backup-export";
import { LanguageError } from "@work-intelligence/shared/language-error";
import type { WorkIntelligenceStore } from "@work-intelligence/storage";
import type {
  BackupWorkerCloseRequest,
  BackupWorkerOperation,
  BackupWorkerReply,
  BackupWorkerRequest,
  SerializedWorkerError,
} from "./backup-worker-client.js";

interface BackupWorkerData {
  databasePath: string;
  backup: BackupRetentionOptions;
  expectedSchemaVersion: number;
}

function serializeError(error: unknown, depth = 0): SerializedWorkerError {
  if (error instanceof Error) {
    const candidate = error as Error & {
      code?: unknown;
      errcode?: unknown;
      errstr?: unknown;
      statusCode?: unknown;
    } & Pick<SerializedWorkerError, "limit" | "incomplete" | "oversize">;
    const cause = error.cause !== undefined && depth < 5 ? serializeError(error.cause, depth + 1) : undefined;
    return {
      name: error.name,
      message: error.message,
      ...(error instanceof LanguageError && typeof error.text !== "string" ? { text: error.text } : {}),
      ...(candidate.code === undefined ? {} : { code: candidate.code }),
      ...(candidate.errcode === undefined ? {} : { errcode: candidate.errcode }),
      ...(candidate.errstr === undefined ? {} : { errstr: candidate.errstr }),
      ...(candidate.statusCode === undefined ? {} : { statusCode: candidate.statusCode }),
      ...(candidate.limit === undefined ? {} : { limit: candidate.limit }),
      ...(candidate.incomplete === undefined ? {} : { incomplete: candidate.incomplete }),
      ...(candidate.oversize === undefined ? {} : { oversize: candidate.oversize }),
      ...(cause ? { cause } : {}),
    };
  }
  return { name: "Error", message: String(error) };
}

function errorResponse(id: number, error: unknown): BackupWorkerReply {
  return { id, ok: false, error: serializeError(error) };
}

// The writable store opens without migrating: the API process owns the schema and checked it first.
class WorkerStores {
  private exporter: BackupExportStore | undefined;
  private previewer: WorkIntelligenceStore | undefined;
  private writer: WorkIntelligenceStore | undefined;

  public constructor(private readonly context: BackupWorkerData) {}

  public exportStore(): BackupExportStore {
    this.exporter ??= new BackupExportStore(this.context.databasePath, {
      backup: this.context.backup,
      expectedSchemaVersion: this.context.expectedSchemaVersion,
    });
    return this.exporter;
  }

  public async previewStore(): Promise<WorkIntelligenceStore> {
    if (!this.previewer) {
      const { WorkIntelligenceStore } = await import("@work-intelligence/storage");
      this.previewer ??= new WorkIntelligenceStore(this.context.databasePath, {
        backup: this.context.backup,
        mode: "read-only",
        expectedSchemaVersion: this.context.expectedSchemaVersion,
      });
    }
    return this.previewer;
  }

  public async writableStore(): Promise<WorkIntelligenceStore> {
    if (!this.writer) {
      const { WorkIntelligenceStore } = await import("@work-intelligence/storage");
      this.writer ??= new WorkIntelligenceStore(this.context.databasePath, {
        backup: this.context.backup,
        mode: "existing",
        expectedSchemaVersion: this.context.expectedSchemaVersion,
      });
    }
    return this.writer;
  }

  public close(): void {
    for (const store of [this.exporter, this.previewer, this.writer]) store?.close();
  }
}

async function executeOperation(stores: WorkerStores, operation: BackupWorkerOperation): Promise<unknown> {
  switch (operation.type) {
    case "createBackup":
      return stores.exportStore().createBackup();
    case "backupIfDue":
      return stores.exportStore().backupIfDue();
    case "exportTo":
      return stores.exportStore().exportTo(operation.target, operation.options);
    case "exportProjectData":
      return stores.exportStore().writeProjectData(operation.scope, operation.target, operation.maxBytes);
    case "previewProjectDataImport": {
      const store = await stores.previewStore();
      const { previewProjectDataImportUpload } = await import("./http.js");
      return previewProjectDataImportUpload(store, operation.upload);
    }
    case "importProjectData": {
      const store = await stores.writableStore();
      const { importProjectDataUpload } = await import("./http.js");
      return importProjectDataUpload(store, operation.upload);
    }
    case "inspectStagedProjectDataImport": {
      const store = await stores.previewStore();
      const { inspectStagedProjectDataImport } = await import("./http.js");
      return inspectStagedProjectDataImport(store, operation.upload);
    }
    case "deleteProject":
      return (await stores.writableStore()).deleteProject(operation.projectId, operation.confirmationName);
    case "deleteSession":
      return (await stores.writableStore()).deleteSession(operation.sessionId);
    case "deleteKnowledgePage":
      return (await stores.writableStore()).deleteKnowledgePage(operation.pageId, operation.expected);
    case "finishOwedDeletion":
      return (await stores.writableStore()).finishOwedDeletion();
  }
}

function send(reply: BackupWorkerReply, callback?: () => void): void {
  process.send?.(reply, undefined, undefined, callback);
}

let closing = false;

function handleClose(stores: WorkerStores, request: BackupWorkerCloseRequest): void {
  closing = true;
  let reply: BackupWorkerReply;
  try {
    stores.close();
    reply = { id: request.id, ok: true, value: null };
  } catch (error) {
    reply = errorResponse(request.id, error);
  }
  send(reply, () => process.disconnect?.());
}

if (!process.send) {
  throw new Error("The background worker must be started by the API process.");
}
const stores = new WorkerStores(JSON.parse(process.argv[2] ?? "{}") as BackupWorkerData);
// Operations run one at a time in arrival order; a lazy import must not let a later request or the close overtake
// an earlier one.
let queue: Promise<void> = Promise.resolve();

process.on("disconnect", () => {
  if (!closing) process.exit(0);
});

process.on("message", (message: BackupWorkerRequest | BackupWorkerCloseRequest) => {
  queue = queue.then(async () => {
    if ("close" in message) {
      handleClose(stores, message);
      return;
    }
    try {
      send({ id: message.id, ok: true, value: await executeOperation(stores, message.operation) });
    } catch (error) {
      send(errorResponse(message.id, error));
    }
  });
});
