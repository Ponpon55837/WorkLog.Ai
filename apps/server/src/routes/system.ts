import type { ServerResponse } from "node:http";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { DatabaseBackup, ProjectDataExportScope, SystemStatus } from "@work-intelligence/core";
import { EXPORT_UNREADABLE_CELLS_HEADER } from "@work-intelligence/core";
import { APP_VERSION } from "@work-intelligence/shared/app-version";
import { INSTANCE_PROOF_HEADER } from "@work-intelligence/shared/instance-proof";
import {
  databaseBackupFileNameSchema,
  deleteDatabaseBackupBodySchema,
  discardStagedImportBodySchema,
  importDifferencesQuerySchema,
  projectDataImportOptionsSchema,
  projectDataExportRequestSchema,
  flattenInputError,
} from "@work-intelligence/schema";
import { conflictsInLanguage, LATEST_SCHEMA_VERSION, reasonInLanguage } from "@work-intelligence/storage";
import type { DisplayLanguage } from "../../../../scripts/entry/display-language.mjs";
import { inspectDatabaseReadOnlyMetadata, shouldSuggestReclaim } from "../database-inspection.js";
import {
  MAX_PROJECT_IMPORT_BYTES,
  readJsonBody,
  receiveJsonBodyFile,
  sendError,
  sendJson,
  sendProjectDataTransferError,
} from "../http.js";
import { getSqliteRuntimeStatus } from "../sqlite-runtime.js";
import { StagedImportError } from "../staged-imports.js";
import { createTransferDirectory, removeTransferDirectory } from "../transfer-workspace.js";
import {
  parseRequestInput,
  type ProjectDataImportUpload,
  type Route,
  type RouteContext,
  type RouteServices,
} from "./router.js";

// Large reads cut the per-chunk overhead: a 25 MB snapshot in about 25 chunks instead of 400.
const EXPORT_READ_CHUNK_BYTES = 1024 * 1024;
const IMPORT_OPTIONS_INVALID: Record<DisplayLanguage, string> = {
  "zh-TW": "匯入選項格式錯誤。",
  "en-US": "The import options are not valid.",
};

const IMPORT_DIFFERENCES_CHANGED: Record<DisplayLanguage, string> = {
  "zh-TW": "預覽之後這台電腦的資料變動了；請重新預覽。",
  "en-US": "The data on this computer changed after the preview. Preview the file again.",
};

async function sendDatabaseExport(services: RouteContext["services"], response: ServerResponse): Promise<void> {
  const { backgroundStore } = services;
  const directory = createTransferDirectory(services.transferRoot, "export");
  try {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "");
    const fileName = `work-intelligence-export-${stamp}.sqlite`;
    const target = join(directory, fileName);
    // A staging copy, streamed once and removed below: nothing needs it on disk after a crash, so skip the fsyncs.
    const { bytes } = await backgroundStore.exportTo(target, { durable: false, privateTarget: true });
    response.writeHead(200, {
      "Content-Type": "application/vnd.sqlite3",
      "Content-Length": String(bytes),
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    await pipeline(createReadStream(target, { highWaterMark: EXPORT_READ_CHUNK_BYTES }), response);
  } finally {
    removeTransferDirectory(directory);
  }
}

async function sendProjectDataExport(
  services: RouteContext["services"],
  scope: ProjectDataExportScope,
  response: ServerResponse,
): Promise<void> {
  const directory = createTransferDirectory(services.transferRoot, "export");
  try {
    const target = join(directory, "export.json");
    // Counted while written: a file over the import limit could not be imported again, and writing gigabytes first
    // only to answer 413 wastes disk and time.
    const { bytes, unreadableCells } = await services.backgroundStore.exportProjectData(
      scope,
      target,
      MAX_PROJECT_IMPORT_BYTES,
    );
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const fileName = `work-intelligence-projects-${stamp}.json`;
    response.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(bytes),
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      [EXPORT_UNREADABLE_CELLS_HEADER]: String(unreadableCells),
    });
    await pipeline(createReadStream(target, { highWaterMark: EXPORT_READ_CHUNK_BYTES }), response);
  } finally {
    removeTransferDirectory(directory);
  }
}

async function withImportUpload<T>(
  context: RouteContext,
  operation: (upload: ProjectDataImportUpload) => Promise<T>,
): Promise<T> {
  const directory = createTransferDirectory(context.services.transferRoot, "import");
  try {
    const path = join(directory, "import.json");
    await receiveJsonBodyFile(context.request, path, MAX_PROJECT_IMPORT_BYTES);
    return await operation({ path, directory });
  } finally {
    removeTransferDirectory(directory);
  }
}

function sendStagedImportError({ response, language }: RouteContext, error: unknown): boolean {
  if (!(error instanceof StagedImportError)) return false;
  sendError(response, error.statusCode, error.describe(language));
  return true;
}

const hasLeft = (response: ServerResponse): boolean => response.destroyed || response.closed;

async function stageImport(context: RouteContext): Promise<void> {
  const { response, services, url } = context;
  try {
    const reservation = services.stagedImports.reserve();
    try {
      await receiveJsonBodyFile(context.request, reservation.path, MAX_PROJECT_IMPORT_BYTES);
      const strategy = url.searchParams.get("strategy");
      const inspection = await services.backgroundStore.inspectStagedProjectDataImport({
        path: reservation.path,
        directory: reservation.directory,
        envelope: "bundle",
        options: strategy === null ? {} : { strategy },
      });
      // The client left after the body arrived: nobody learns the id, so keeping the file would only hold a slot.
      if (hasLeft(response)) {
        reservation.discard();
        return;
      }
      reservation.commit();
      sendJson(response, 201, {
        stagingId: reservation.id,
        expiresAt: reservation.expiresAt.toISOString(),
        ...inspection,
        preview: conflictsInLanguage(inspection.preview, context.language),
      });
    } catch (error) {
      reservation.discard();
      throw error;
    }
  } catch (error) {
    if (!sendStagedImportError(context, error) && !sendProjectDataTransferError(response, error, context)) throw error;
  }
}

async function useStagedImport(context: RouteContext, apply: boolean): Promise<void> {
  const { response, services, params } = context;
  const { stagedImports, backgroundStore } = services;
  try {
    const options = await readJsonBody(context.request);
    // The choices are checked before the id, so a wrong field is named even when the file has expired.
    const parsed = parseRequestInput(projectDataImportOptionsSchema, options);
    if (!parsed.success) {
      sendError(response, 400, IMPORT_OPTIONS_INVALID[context.language], flattenInputError(parsed.error));
      return;
    }
    const id = params.stagingId ?? "";
    const left = () => hasLeft(response);
    const result = apply
      ? await stagedImports.use(id, options, (upload) => backgroundStore.importProjectData(upload))
      : await stagedImports.preview(id, options, left, (upload) => backgroundStore.previewProjectDataImport(upload));
    // A failed import keeps the file, so the user can change a choice and retry.
    if (apply) stagedImports.remove(id);
    if (result && !left()) sendJson(response, 200, conflictsInLanguage(result, context.language));
  } catch (error) {
    if (!sendStagedImportError(context, error) && !sendProjectDataTransferError(response, error, context)) throw error;
  }
}

/**
 * The rows are read from what the preview left beside the file. Where the data here changed since, the file is previewed
 * once more: another plan is refused, the same one goes on with its rows.
 */
async function listImportDifferences(context: RouteContext): Promise<void> {
  const { request, response, services, store, params, language } = context;
  try {
    const parsed = parseRequestInput(importDifferencesQuerySchema, await readJsonBody(request));
    if (!parsed.success) {
      sendError(response, 400, IMPORT_OPTIONS_INVALID[language], flattenInputError(parsed.error));
      return;
    }
    const query = parsed.data;
    const page = await services.stagedImports.use(params.stagingId ?? "", query.options, async (upload) => {
      const kept = store.listImportDifferences(upload.directory, query);
      if (kept) return kept;
      await services.backgroundStore.previewProjectDataImport(upload);
      return store.listImportDifferences(upload.directory, query);
    });
    if (page) sendJson(response, 200, page);
    else sendError(response, 409, IMPORT_DIFFERENCES_CHANGED[language], undefined, "import_plan_changed");
  } catch (error) {
    if (!sendStagedImportError(context, error) && !sendProjectDataTransferError(response, error, context)) throw error;
  }
}

// A JSON body is required, as for every other DELETE, so a cross-site form cannot send it.
async function discardStagedImport({ request, response, services, params }: RouteContext): Promise<void> {
  const parsed = parseRequestInput(discardStagedImportBodySchema, await readJsonBody(request));
  if (!parsed.success) {
    sendError(response, 400, "取消匯入請求無效。", flattenInputError(parsed.error));
    return;
  }
  services.stagedImports.remove(params.stagingId ?? "");
  response.writeHead(204);
  response.end();
}

function mcpWithoutLease(
  mcp: ReturnType<RouteServices["mcpRuntimeStatus"]>,
  services: RouteServices,
): SystemStatus["mcp"] {
  const { backendScopeId, observedScopeId, directoryWritable, cause } = services.mcpLeaseDiagnosis(mcp.activeProcesses);
  return {
    ...mcp,
    agentObservedWithoutLease: true,
    leaseDiagnosis: {
      cause: cause ?? "lease_unreported",
      backendScopeId,
      ...(observedScopeId ? { observedScopeId } : {}),
      ...(directoryWritable === undefined ? {} : { directoryWritable }),
    },
  };
}

async function systemStatus({ store, response, services }: RouteContext): Promise<void> {
  const database =
    store.databasePath === ":memory:"
      ? { state: "ok" as const, schemaVersion: LATEST_SCHEMA_VERSION }
      : await inspectDatabaseReadOnlyMetadata(store.databasePath);
  let backupSnapshot: { available: boolean; backups: DatabaseBackup[] } = { available: false, backups: [] };
  try {
    const result = store.listBackups();
    if (result.outcome === "database_backups") {
      backupSnapshot = { available: true, backups: result.backups };
    }
  } catch {
    // Report backup metrics as unavailable without exposing filesystem details.
  }
  const mcp = services.mcpRuntimeStatus();
  const agents = services.agentConnections();
  const agentObserved = [agents.codex?.observation, agents.claudeCode?.observation].some(
    (state) => state === "current" || state === "stale",
  );
  const automaticBackup = backupSnapshot.backups.find((backup) => backup.kind === "automatic") ?? null;
  const status: SystemStatus = {
    version: APP_VERSION,
    schemaVersion: LATEST_SCHEMA_VERSION,
    database: {
      path: store.databasePath,
      bytes: database.bytes ?? null,
      state: database.state,
      schemaVersion: database.schemaVersion ?? null,
      ...(database.reclaimableBytes === undefined
        ? {}
        : {
            reclaimableBytes: database.reclaimableBytes,
            reclaimSuggested: shouldSuggestReclaim(database.reclaimableBytes, database.bytes ?? 0),
          }),
    },
    backups: {
      available: backupSnapshot.available,
      latestAutomatic: automaticBackup,
      count: backupSnapshot.backups.length,
      totalBytes: backupSnapshot.backups.reduce((total, backup) => total + backup.bytes, 0),
    },
    maintenance: database.maintenance ?? null,
    userService: await services.userServiceStatus(),
    ...(services.desktop ? { desktop: services.desktop.status } : {}),
    mcp: mcp.activeProcesses === 0 && agentObserved ? mcpWithoutLease(mcp, services) : mcp,
    agents,
    sseConnections: services.eventClientCount(),
    sqlite: getSqliteRuntimeStatus(),
  };
  sendJson(response, 200, status);
}

async function deleteBackup({ store, request, response, params, language }: RouteContext): Promise<void> {
  // JSON-only, so a cross-site form cannot trigger a destructive action.
  const body = await readJsonBody(request);
  const parsedBody = parseRequestInput(deleteDatabaseBackupBodySchema, body);
  if (!parsedBody.success) {
    sendError(response, 400, "刪除備份請求無效。", flattenInputError(parsedBody.error));
    return;
  }
  let fileName: string;
  try {
    fileName = decodeURIComponent(params.fileName!);
  } catch {
    sendError(response, 400, "備份檔名無效。");
    return;
  }
  const parsedFileName = databaseBackupFileNameSchema.safeParse(fileName);
  if (!parsedFileName.success) {
    sendError(response, 400, "備份檔名無效。");
    return;
  }

  const result = reasonInLanguage(store.deleteBackup(parsedFileName.data), language);
  if (result.outcome === "backup_deleted") {
    sendJson(response, 200, result);
  } else if (result.outcome === "backup_not_found") {
    sendError(response, 404, "找不到這份備份。");
  } else if (result.outcome === "invalid_backup_file_name") {
    sendError(response, 400, "備份檔名無效。");
  } else {
    sendError(response, 409, result.reason, undefined, "backup_unavailable");
  }
}

/** Runs `work` for the projects the body names, and answers a refusal of the export the same way for each of its routes. */
async function withExportScope(
  { response, language }: RouteContext,
  body: unknown,
  work: (scope: ProjectDataExportScope) => Promise<void> | void,
): Promise<void> {
  const parsed = parseRequestInput(projectDataExportRequestSchema, body);
  if (!parsed.success) {
    sendError(response, 400, "匯出範圍無效。", flattenInputError(parsed.error));
    return;
  }
  try {
    await work(parsed.data);
  } catch (error) {
    const exported = { projects: parsed.data.projectIds.length, language };
    if (!sendProjectDataTransferError(response, error, exported)) throw error;
  }
}

/** `{}` asks for the whole database. An empty list is a choice of nothing, and is refused as one. */
function isEmptyObject(body: unknown): boolean {
  return typeof body === "object" && body !== null && !Array.isArray(body) && Object.keys(body).length === 0;
}

async function exportData(context: RouteContext): Promise<void> {
  const { request, response, services } = context;
  const body = await readJsonBody(request);
  if (isEmptyObject(body)) {
    await sendDatabaseExport(services, response);
    return;
  }
  await withExportScope(context, body, (scope) => sendProjectDataExport(services, scope, response));
}

async function previewExport(context: RouteContext): Promise<void> {
  const { request, response, store } = context;
  await withExportScope(context, await readJsonBody(request), (scope) =>
    sendJson(response, 200, store.previewProjectDataExport(scope)),
  );
}

async function previewImport(context: RouteContext): Promise<void> {
  try {
    const preview = await withImportUpload(context, (upload) =>
      context.services.backgroundStore.previewProjectDataImport(upload),
    );
    sendJson(context.response, 200, conflictsInLanguage(preview, context.language));
  } catch (error) {
    if (!sendProjectDataTransferError(context.response, error, context)) throw error;
  }
}

async function importData(context: RouteContext): Promise<void> {
  try {
    const result = await withImportUpload(context, (upload) =>
      context.services.backgroundStore.importProjectData(upload),
    );
    sendJson(context.response, 200, conflictsInLanguage(result, context.language));
  } catch (error) {
    if (!sendProjectDataTransferError(context.response, error, context)) throw error;
  }
}

export const systemRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/api/health",
    handler: ({ store, request, response, services }) => {
      let databaseHealthy = true;
      try {
        store.listProjects();
      } catch {
        databaseHealthy = false;
      }
      const proof = services.instanceProof(request);
      if (proof) response.setHeader(INSTANCE_PROOF_HEADER, proof);
      sendJson(response, databaseHealthy ? 200 : 503, {
        ok: databaseHealthy,
        app: "Work Intelligence",
        version: APP_VERSION,
        schemaVersion: LATEST_SCHEMA_VERSION,
        policy: "explicit-opt-in/default-deny",
        database: databaseHealthy ? "connected" : "unavailable",
        sqlite: getSqliteRuntimeStatus(),
      });
    },
  },
  { method: "GET", pattern: "/api/system/status", handler: systemStatus },
  { method: "GET", pattern: "/api/events", handler: ({ response, services }) => services.startEventStream(response) },
  {
    method: "POST",
    pattern: "/api/system/pick-folder",
    handler: async ({ request, response, services, language }) => {
      // JSON-only like every POST, so a cross-site form cannot pop a dialog on the user's screen.
      await readJsonBody(request);
      sendJson(response, 200, await services.pickFolder(language));
    },
  },
  {
    method: "GET",
    pattern: "/api/backups",
    handler: ({ store, response }) => {
      const result = store.listBackups();
      if (result.outcome === "backup_unavailable") {
        sendJson(response, 409, { ...result, error: result.reason, code: "backup_unavailable" });
      } else {
        sendJson(response, 200, result);
      }
    },
  },
  {
    method: "POST",
    pattern: "/api/backups",
    handler: async ({ request, response, services }) => {
      // JSON-only, so a cross-site form post cannot trigger a backup.
      await readJsonBody(request);
      const result = await services.backgroundStore.createBackup();
      if (result.outcome === "backup_unavailable") {
        sendJson(response, 409, { ...result, error: result.reason, code: "backup_unavailable" });
      } else {
        sendJson(response, 201, result);
      }
    },
  },
  { method: "DELETE", pattern: "/api/backups/:fileName*", handler: deleteBackup },
  { method: "POST", pattern: "/api/export", handler: exportData },
  {
    method: "GET",
    pattern: "/api/export/projects",
    handler: ({ store, response }) => sendJson(response, 200, { projects: store.listProjectDataCounts() }),
  },
  { method: "POST", pattern: "/api/export/preview", handler: previewExport },
  {
    method: "GET",
    pattern: "/api/import/history",
    handler: ({ store, response }) => sendJson(response, 200, store.listImportHistory()),
  },
  { method: "POST", pattern: "/api/import/preview", handler: previewImport },
  { method: "POST", pattern: "/api/import", handler: importData },
  { method: "POST", pattern: "/api/import/staged", handler: stageImport },
  {
    method: "POST",
    pattern: "/api/import/staged/:stagingId/preview",
    handler: (context) => useStagedImport(context, false),
  },
  { method: "POST", pattern: "/api/import/staged/:stagingId/differences", handler: listImportDifferences },
  { method: "POST", pattern: "/api/import/staged/:stagingId", handler: (context) => useStagedImport(context, true) },
  { method: "DELETE", pattern: "/api/import/staged/:stagingId", handler: discardStagedImport },
];
