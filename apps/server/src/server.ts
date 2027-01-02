import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import {
  CHANGE_POSITION_HEADER,
  EXPORT_UNREADABLE_CELLS_HEADER,
  changePosition,
  DISPLAY_LANGUAGE_HEADER,
  EVENT_STREAM_RETRY_SECONDS,
  type ApiErrorCode,
  type SystemAgentConnections,
  type UserServiceStatus,
} from "@work-intelligence/core";
import {
  databaseUnavailableMessage,
  databaseUnavailableReason,
  type DatabaseUnavailableReason,
  InvalidChangedPathError,
  isDatabaseSchemaChangedError,
  type ProjectionDefinition,
  SessionContentTimeError,
  StoredValueTooLargeError,
  WorkIntelligenceStore,
  SWEEP_IDLE_MS,
} from "@work-intelligence/storage";
import {
  computeInstanceProof,
  INSTANCE_CHALLENGE_HEADER,
  isValidInstanceChallenge,
} from "@work-intelligence/shared/instance-proof";
import type { DesktopBackendActivity } from "@work-intelligence/schema";
import { getMcpLeaseScopeId, getMcpRuntimeStatus } from "@work-intelligence/shared/mcp-runtime";
import {
  isDisplayLanguage,
  processLanguage,
  writeDisplayLanguage,
  type DisplayLanguage,
} from "../../../scripts/entry/display-language.mjs";
import { createFolderPicker } from "./folder-picker.js";
import { BackupWorkerOutOfMemoryError, BackupWorkerTimeoutError } from "./backup-worker-errors.js";
import { inspectAgentConnections } from "./doctor-core.js";
import {
  importProjectDataUpload,
  inspectStagedProjectDataImport,
  JSON_HEADERS,
  previewProjectDataImportUpload,
  RequestBodyError,
  sendError,
} from "./http.js";
import { StagedImports } from "./staged-imports.js";
import { transferRoot as defaultTransferRoot } from "./transfer-workspace.js";
import { defaultUsageScanContext, InlineUsageOperations, type UsageOperations } from "./usage-scan.js";
import { getUserServiceStatusAsync } from "./user-service.js";
import { mcpLeaseDiagnosis, withHostObservations } from "./agent-observations.js";
import { createDesktopRouteServices, type DesktopHandlerOptions } from "./desktop-services.js";
import { Router, apiRoutes, type BackgroundStoreOperations, type RouteServices } from "./routes/index.js";
import { resolveWebDirectory } from "./web-directory.js";
import type { TextTable } from "./text-table.js";
import { applyProductionSecurityHeaders, createStaticFilesHandler } from "./static-files.js";

const DATABASE_UNAVAILABLE_RESPONSES: Record<DatabaseUnavailableReason, { status: number; code: ApiErrorCode }> = {
  busy: { status: 503, code: "database_busy" },
  read_only: { status: 503, code: "database_read_only" },
  disk_full: { status: 507, code: "database_disk_full" },
};
const FAILURE_TEXT = {
  serverRestartRequired: {
    "zh-TW": () => "資料庫 schema 已更新，請重新啟動 Work Intelligence server。",
    "en-US": () => "The database schema was updated. Restart the Work Intelligence server.",
  },
  workerOutOfMemory: {
    "zh-TW": () => "匯入檔太大，背景處理記憶體不足；後端仍正常運作。",
    "en-US": () =>
      "The import file is too large: the background process ran out of memory. The backend is still running.",
  },
  workerTimeout: {
    "zh-TW": () => "背景處理逾時而被停止；後端仍正常運作，請稍後再試。",
    "en-US": () =>
      "The background process took too long and was stopped. The backend is still running; try again later.",
  },
} satisfies TextTable;
const DEFAULT_MAX_EVENT_CLIENTS = 32;
const EVENT_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const REQUEST_ORIGIN = "http://127.0.0.1";

const router = new Router(apiRoutes);

const defaultAllowedOrigins = resolveWebDirectory() ? "" : "http://127.0.0.1:5966,http://localhost:5966";
const allowedOrigins = new Set(
  (process.env.WORK_INTELLIGENCE_ALLOWED_ORIGINS ?? defaultAllowedOrigins)
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0 && origin !== "*"),
);

if ((process.env.WORK_INTELLIGENCE_ALLOWED_ORIGINS ?? "").split(",").some((origin) => origin.trim() === "*")) {
  console.error(
    "[work-intelligence] WORK_INTELLIGENCE_ALLOWED_ORIGINS=* is not allowed; using the explicit origin allowlist instead.",
  );
}

// DNS rebinding guard: a rebound page's GETs carry no Origin header, but Host still names the attacker's domain or port.
// Only loopback names on the listening port, and the exact host:port of an allowlisted origin, pass.
const LOOPBACK_HOSTNAMES = ["127.0.0.1", "localhost", "[::1]"];
const allowedOriginHosts = new Set<string>();
// An origin on its scheme's default port is also reached without a port in Host (for example behind a TLS proxy).
const allowedPortlessHostnames = new Set<string>();
for (const origin of allowedOrigins) {
  try {
    const url = new URL(origin);
    allowedOriginHosts.add(`${url.hostname}:${url.port || (url.protocol === "https:" ? "443" : "80")}`);
    if (!url.port) allowedPortlessHostnames.add(url.hostname);
  } catch {
    // An unparsable origin cannot match a browser Origin header either; ignore it here.
  }
}

function isAllowedHost(hostHeader: string | undefined, listenPort: number | undefined): boolean {
  if (!hostHeader) {
    return false;
  }
  try {
    const { hostname, port } = new URL(`http://${hostHeader}`);
    const hostPort = `${hostname}:${port || "80"}`;
    if (allowedOriginHosts.has(hostPort)) {
      return true;
    }
    if (!/:\d+$/.test(hostHeader) && allowedPortlessHostnames.has(hostname)) {
      return true;
    }
    // In-process test requests have no real socket, so there is no listening port to compare.
    const portMatches = listenPort === undefined || hostPort === `${hostname}:${listenPort}`;
    return portMatches && LOOPBACK_HOSTNAMES.includes(hostname);
  } catch {
    return false;
  }
}

function applyCorsHeaders(request: IncomingMessage, response: ServerResponse): void {
  const origin = request.headers.origin;
  if (!origin || isSameOrigin(request, origin) || !allowedOrigins.has(origin)) {
    return;
  }

  response.setHeader("Access-Control-Allow-Headers", `Content-Type,${DISPLAY_LANGUAGE_HEADER}`);
  response.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  response.setHeader("Access-Control-Allow-Origin", origin);
  response.setHeader("Access-Control-Expose-Headers", `${CHANGE_POSITION_HEADER},${EXPORT_UNREADABLE_CELLS_HEADER}`);
  response.setHeader("Vary", "Origin");
}

function isSameOrigin(request: IncomingMessage, origin: string): boolean {
  if (!request.headers.host) {
    return false;
  }
  try {
    return new URL(origin).origin === new URL(`http://${request.headers.host}`).origin;
  } catch {
    return false;
  }
}

/**
 * Origin-form only. The target is appended to a fixed origin, not resolved against it, so it can never name a host.
 *
 * @internal
 */
export function parseRequestTarget(target: string): URL | undefined {
  if (!target.startsWith("/") || target.startsWith("//")) return undefined;
  try {
    return new URL(REQUEST_ORIGIN + target);
  } catch {
    return undefined;
  }
}

type EventName = "changed" | "agent-reads-changed";
/** Per projection, a number of answers that said it was behind or being built (`store.passingAnswerCounts`). */
type AnswerCounts = Map<ProjectionDefinition, number>;

/** @internal test-only */
export interface ApiHandlerOptions {
  pickFolder?: RouteServices["pickFolder"];
  eventPollIntervalMs?: number;
  maxEventClients?: number;
  webDirectory?: string;
  repositoryRoot?: string;
  mcpRuntimeStatus?: () => ReturnType<typeof getMcpRuntimeStatus>;
  agentConnections?: () => SystemAgentConnections;
  userServiceStatus?: () => UserServiceStatus | Promise<UserServiceStatus>;
  backgroundStore?: BackgroundStoreOperations;
  usage?: UsageOperations;
  backgroundActivity?: () => readonly DesktopBackendActivity[];
  transferRoot?: string;
  /**
   * When set, `/api/health` answers a valid challenge header with an HMAC proof so the parent can tell this process
   * from a squatter on the port; the id itself is never sent.
   */
  instanceRunId?: string;
  desktop?: DesktopHandlerOptions;
}

/** @internal test-only */
export type ApiHandler = ((request: IncomingMessage, response: ServerResponse) => Promise<void>) & {
  closeEventStreams: () => void;
  discardStagedImports: () => void;
  activity: () => DesktopBackendActivity[];
  hasPendingImport: () => boolean;
};

/** What the request asks for, else what its browser reports, else the recorded or the system language. */
function requestLanguage(request: IncomingMessage, url: URL): DisplayLanguage {
  const asked = [url.searchParams.get("locale"), request.headers[DISPLAY_LANGUAGE_HEADER]];
  return asked.find(isDisplayLanguage) ?? processLanguage();
}

/** Answers a request that failed: each error it knows has its own status, any other is an internal error. */
function sendFailure(
  store: Pick<WorkIntelligenceStore, "explainFailure">,
  request: IncomingMessage,
  response: ServerResponse,
  error: unknown,
): void {
  const language = requestLanguage(request, parseRequestTarget(request.url || "/") ?? new URL(REQUEST_ORIGIN));
  if (error instanceof RequestBodyError) {
    sendError(response, error.statusCode, error.describe(language));
    return;
  }

  if (error instanceof StoredValueTooLargeError && !response.headersSent) {
    sendError(response, 413, error.describe(language), undefined, error.code);
    return;
  }

  if (response.headersSent) {
    // A streamed download failed midway (busy or otherwise); headers are gone, so cut the connection
    // and let the client see an incomplete file instead of throwing while writing a second response.
    console.error("[work-intelligence] API request failed after the response started", error);
    response.destroy();
    return;
  }

  const known = knownFailure(store.explainFailure(error), language);
  if (known) {
    sendError(response, known.status, known.message, undefined, known.code);
    return;
  }

  console.error("[work-intelligence] API request failed", error);
  sendError(response, 500, "Internal server error.");
}

function createInlineBackgroundStore(store: WorkIntelligenceStore): BackgroundStoreOperations {
  return {
    async createBackup() {
      return store.createBackup();
    },
    async backupIfDue() {
      return store.backupIfDue();
    },
    async exportTo(target, options) {
      return store.exportTo(target, options);
    },
    async exportProjectData(scope, target, maxBytes) {
      return store.writeProjectDataExport(scope, target, maxBytes);
    },
    async previewProjectDataImport(upload) {
      return previewProjectDataImportUpload(store, upload);
    },
    async importProjectData(upload) {
      return importProjectDataUpload(store, upload);
    },
    async inspectStagedProjectDataImport(upload) {
      return inspectStagedProjectDataImport(store, upload);
    },
    async deleteProject(projectId, confirmationName) {
      return store.deleteProject(projectId, confirmationName);
    },
    async deleteSession(sessionId) {
      return store.deleteSession(sessionId);
    },
    async deleteKnowledgePage(pageId, expected) {
      return store.deleteKnowledgePage(pageId, expected);
    },
    async close() {},
  };
}

/** The answer to a failure that has a status and a code of its own; any other is a 500. */
function knownFailure(
  error: unknown,
  language: DisplayLanguage,
): { status: number; message: string; code: ApiErrorCode } | undefined {
  if (isDatabaseSchemaChangedError(error)) {
    return { status: 503, message: FAILURE_TEXT.serverRestartRequired[language](), code: "server_restart_required" };
  }
  if (error instanceof SessionContentTimeError) return { status: 409, message: error.message, code: error.code };
  if (error instanceof InvalidChangedPathError) return { status: 400, message: error.message, code: "invalid_input" };
  // 413, not 500: retrying the same document cannot succeed; the code keeps it apart from `payload_too_large`.
  if (error instanceof BackupWorkerOutOfMemoryError) {
    return { status: 413, message: FAILURE_TEXT.workerOutOfMemory[language](), code: error.code };
  }
  if (error instanceof BackupWorkerTimeoutError) {
    return { status: 503, message: FAILURE_TEXT.workerTimeout[language](), code: "service_unavailable" };
  }
  const unavailable = databaseUnavailableReason(error);
  return (
    unavailable && {
      ...DATABASE_UNAVAILABLE_RESPONSES[unavailable],
      message: databaseUnavailableMessage(unavailable, error, language),
    }
  );
}

export function createApiHandler(store: WorkIntelligenceStore, options: ApiHandlerOptions = {}): ApiHandler {
  const pickFolder = options.pickFolder ?? createFolderPicker();
  const serveWebFiles = options.webDirectory ? createStaticFilesHandler(options.webDirectory) : undefined;
  const repositoryRoot = options.repositoryRoot ?? DEFAULT_REPOSITORY_ROOT;
  const inspectConnections =
    options.agentConnections ??
    (() => {
      const facts = options.desktop?.getFacts ? options.desktop.getFacts() : options.desktop?.facts;
      const connections = inspectAgentConnections({
        repositoryRoot,
        ...(facts?.launcherShimPath ? { shimPath: facts.launcherShimPath } : {}),
      });
      return facts?.runtimeRoot ? withHostObservations(connections, facts.runtimeRoot) : connections;
    });
  const queryUserService = options.userServiceStatus ?? (() => getUserServiceStatusAsync({ repositoryRoot }));
  const backgroundStore = options.backgroundStore ?? createInlineBackgroundStore(store);
  const transferRoot = options.transferRoot ?? defaultTransferRoot(store.databasePath);
  const stagedImports = new StagedImports(transferRoot);
  let cachedUserService: { status: UserServiceStatus; expiresAt: number } | undefined;
  let pendingUserService: Promise<UserServiceStatus> | undefined;
  function inspectUserService(): Promise<UserServiceStatus> {
    if (cachedUserService && Date.now() < cachedUserService.expiresAt) return Promise.resolve(cachedUserService.status);
    if (pendingUserService) return pendingUserService;
    pendingUserService = Promise.resolve()
      .then(queryUserService)
      .then((status) => {
        if (status.state !== "unavailable") cachedUserService = { status, expiresAt: Date.now() + 30_000 };
        return status;
      })
      .finally(() => {
        pendingUserService = undefined;
      });
    return pendingUserService;
  }
  /** Each open stream, and the answer counts it was told have caught up; one that has just opened was told of none. */
  const eventClients = new Map<ServerResponse, AnswerCounts>();
  const eventPollIntervalMs = Math.max(1, options.eventPollIntervalMs ?? SWEEP_IDLE_MS);
  const requestedMaxEventClients = options.maxEventClients ?? DEFAULT_MAX_EVENT_CLIENTS;
  const maxEventClients = Number.isFinite(requestedMaxEventClients)
    ? Math.max(1, Math.trunc(requestedMaxEventClients))
    : DEFAULT_MAX_EVENT_CLIENTS;
  let lastChangeToken = store.getChangeToken();
  let lastHeartbeatAt = Date.now();
  let eventPollTimer: ReturnType<typeof setInterval> | undefined;

  function stopEventPolling(): void {
    if (eventPollTimer) {
      clearInterval(eventPollTimer);
      eventPollTimer = undefined;
    }
  }

  function sendEvent(client: ServerResponse, event: EventName): void {
    if (client.destroyed || client.writableEnded) {
      eventClients.delete(client);
      return;
    }
    try {
      // Both event types are deliberately data-free; the browser refetches through the normal API.
      client.write(`event: ${event}\ndata:\n\n`);
    } catch {
      eventClients.delete(client);
    }
  }

  function publishEvent(event: EventName): void {
    for (const client of eventClients.keys()) sendEvent(client, event);
    lastHeartbeatAt = Date.now();
  }

  function readChangeToken(): typeof lastChangeToken | undefined {
    try {
      return store.getChangeToken();
    } catch {
      return undefined;
    }
  }

  function hasCaughtUp(projection: ProjectionDefinition): boolean {
    try {
      return store.hasCaughtUp(projection);
    } catch {
      return false;
    }
  }

  function wasTold(told: AnswerCounts, projection: ProjectionDefinition, answers: number): boolean {
    return (told.get(projection) ?? 0) >= answers;
  }

  /** The projections that have caught up since an answer some client was not told of. One look at each such one. */
  function newlyCaughtUp(): AnswerCounts {
    const clients = [...eventClients.values()];
    const caughtUp = [...store.passingAnswerCounts()].filter(
      ([projection, answers]) => clients.some((told) => !wasTold(told, projection, answers)) && hasCaughtUp(projection),
    );
    return new Map(caughtUp);
  }

  /** Only the clients not yet told; the heartbeat stays due for the others. */
  function publishCaughtUp(caughtUp: AnswerCounts): void {
    for (const [client, told] of eventClients) {
      if ([...caughtUp].some(([projection, answers]) => !wasTold(told, projection, answers))) {
        sendEvent(client, "changed");
      }
    }
  }

  function keepStreamsAlive(): void {
    if (Date.now() - lastHeartbeatAt < EVENT_HEARTBEAT_INTERVAL_MS) return;
    for (const client of eventClients.keys()) {
      if (!client.destroyed && !client.writableEnded) {
        client.write(": keep-alive\n\n");
      }
    }
    lastHeartbeatAt = Date.now();
  }

  function pollDatabaseChanges(): void {
    const changeToken = readChangeToken() ?? lastChangeToken;
    const caughtUp = newlyCaughtUp();
    const databaseChanged =
      changeToken.databaseId !== lastChangeToken.databaseId ||
      changeToken.dataRevision !== lastChangeToken.dataRevision;
    if (databaseChanged) publishEvent("changed");
    else publishCaughtUp(caughtUp);
    if (changeToken.auditRevision !== lastChangeToken.auditRevision) publishEvent("agent-reads-changed");
    for (const told of eventClients.values()) {
      for (const [projection, answers] of caughtUp) told.set(projection, answers);
    }
    lastChangeToken = changeToken;
    keepStreamsAlive();
  }

  function startEventStream(response: ServerResponse): void {
    if (eventClients.size >= maxEventClients) {
      response.setHeader("Retry-After", String(EVENT_STREAM_RETRY_SECONDS));
      sendError(response, 503, "SSE connection limit reached.");
      return;
    }

    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    });
    response.write(": connected\n\n");
    eventClients.set(response, new Map());
    response.once("close", () => {
      eventClients.delete(response);
      if (eventClients.size === 0) {
        stopEventPolling();
      }
    });

    if (!eventPollTimer) {
      lastChangeToken = store.getChangeToken();
      lastHeartbeatAt = Date.now();
      eventPollTimer = setInterval(pollDatabaseChanges, eventPollIntervalMs);
      eventPollTimer.unref();
    }
    // What changed after this is announced; a page that read something older has to read it again.
    response.write(`event: position\ndata: ${changePosition(lastChangeToken)}\n\n`);
  }

  /** Called before anything is read for the answer, so it can hold more than this says, never less. */
  function tellPosition(response: ServerResponse): void {
    const token = readChangeToken();
    if (token) response.setHeader(CHANGE_POSITION_HEADER, changePosition(token));
  }

  /** A write is announced as soon as it is answered, so the page that made it does not wait for the next poll. */
  function announceOnceAnswered(request: IncomingMessage, response: ServerResponse): void {
    if (request.method === "GET" || eventClients.size === 0) return;
    response.once("finish", pollDatabaseChanges);
  }

  const services: RouteServices = {
    pickFolder,
    startEventStream,
    eventClientCount: () => eventClients.size,
    mcpRuntimeStatus: options.mcpRuntimeStatus ?? (() => getMcpRuntimeStatus(repositoryRoot)),
    mcpLeaseDiagnosis: (activeLeases) => mcpLeaseDiagnosis(getMcpLeaseScopeId(repositoryRoot), activeLeases),
    agentConnections: inspectConnections,
    userServiceStatus: inspectUserService,
    ...(options.desktop ? { desktop: createDesktopRouteServices(options.desktop, store.backupDirectory) } : {}),
    backgroundStore,
    usage:
      options.usage ??
      new InlineUsageOperations(
        defaultUsageScanContext(store.databasePath === ":memory:" ? undefined : dirname(store.databasePath)),
      ),
    transferRoot,
    stagedImports,
    instanceProof: (request) => {
      const challenge = request.headers[INSTANCE_CHALLENGE_HEADER];
      return options.instanceRunId && isValidInstanceChallenge(challenge)
        ? computeInstanceProof(options.instanceRunId, challenge)
        : undefined;
    },
  };

  // Every request carries the language, so a folder that cannot be written to is reported once, not per request.
  let displayLanguageFailureLogged = false;

  // Behind a desktop App the App alone records the language: it decides what is shown, the browser only reports it.
  function recordDisplayLanguage(request: IncomingMessage): void {
    const language = request.headers[DISPLAY_LANGUAGE_HEADER];
    if (options.desktop || !isDisplayLanguage(language)) return;
    if (writeDisplayLanguage(language) || displayLanguageFailureLogged) return;
    displayLanguageFailureLogged = true;
    console.error("[work-intelligence] the display language could not be recorded");
  }

  /** A request that may write waits for another process's announced long write here, on a timer; one that reads does not. */
  async function enterRequest({ method = "GET" }: IncomingMessage, handle: () => Promise<void> | void): Promise<void> {
    if (["GET", "HEAD", "OPTIONS"].includes(method)) return handle();
    await store.enterWrite(handle);
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      if (serveWebFiles) {
        applyProductionSecurityHeaders(response);
      }
      if (!isAllowedHost(request.headers.host, request.socket?.localPort)) {
        sendError(response, 421, "Host is not allowed.");
        return;
      }

      applyCorsHeaders(request, response);
      announceOnceAnswered(request, response);

      const origin = request.headers.origin;
      if (origin && !allowedOrigins.has(origin) && !isSameOrigin(request, origin)) {
        sendError(response, 403, "Origin is not allowed.");
        return;
      }

      if (request.method === "OPTIONS") {
        response.writeHead(204, JSON_HEADERS);
        response.end();
        return;
      }

      recordDisplayLanguage(request);

      const requestUrl = parseRequestTarget(request.url || "/");
      if (!requestUrl) {
        sendError(response, 400, "Invalid request target.");
        return;
      }

      const matched = router.match(request.method ?? "GET", requestUrl.pathname);
      if (matched) {
        const { route, params } = matched;
        const language = requestLanguage(request, requestUrl);
        tellPosition(response);
        await enterRequest(request, () =>
          route.handler({ store, request, response, url: requestUrl, params, language, services }),
        );
        return;
      }

      const isApiPath = requestUrl.pathname.split("/").find(Boolean) === "api";
      if (serveWebFiles && !isApiPath && (await serveWebFiles(request, response))) {
        return;
      }

      sendError(response, 404, "Route not found.");
    } catch (error) {
      sendFailure(store, request, response, error);
    }
  }

  // The last resort: `handle` answers every error it knows, and this settles every request.
  const handler = (request: IncomingMessage, response: ServerResponse): Promise<void> =>
    handle(request, response).catch((error: unknown) => {
      console.error("[work-intelligence] API request failed outside its handler", error);
      try {
        if (response.headersSent) response.destroy();
        else sendError(response, 500, "Internal server error.");
      } catch {
        response.destroy();
      }
    });

  return Object.assign(handler, {
    closeEventStreams(): void {
      stopEventPolling();
      for (const client of eventClients.keys()) {
        if (client.destroyed || client.writableEnded) {
          continue;
        }
        try {
          client.end();
        } catch {
          client.destroy();
        }
      }
      eventClients.clear();
    },
    discardStagedImports(): void {
      stagedImports.clear();
    },
    activity(): DesktopBackendActivity[] {
      const kinds = new Set<DesktopBackendActivity>(options.backgroundActivity?.() ?? []);
      if (stagedImports.inUse) kinds.add("import");
      return [...kinds];
    },
    hasPendingImport(): boolean {
      return stagedImports.pending;
    },
  });
}
