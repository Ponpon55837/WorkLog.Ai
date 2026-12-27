import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { MIGRATION_LOCK_BUSY_TIMEOUT_MS } from "@work-intelligence/shared";
import { APP_VERSION } from "@work-intelligence/shared/app-version";
import { MCP_SELFTEST_ENVIRONMENT } from "@work-intelligence/shared/mcp-contract-fingerprint";
import {
  getMcpRestartStatus,
  type McpProcessRegistration,
  type McpRestartStatus,
  mcpKeepsLease,
  registerMcpLease,
} from "@work-intelligence/shared/mcp-runtime";
import { backupOptionsFromEnvironment, LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "@work-intelligence/storage";
import { AgentObservationRecorder } from "./agent-observation.js";
import { configDirectory, databasePathFor, STANDALONE } from "./database-location.js";
import { PROCESS_TEXT } from "./process-text.js";
import { serverLanguage } from "./server-language.js";
import { createWorkIntelligenceMcpServer } from "./server.js";
import { McpStoreAccess } from "./store-access.js";
import { createLauncherUpdateCheck, readLauncherIdentity, supervisedRestartStatus } from "./supervision.js";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(appRoot, "../..");
const databasePath = databasePathFor(resolve(appRoot, "../.."));

/** The identity the build wrote into the entry shell (index.ts): a repository build's dist hash and compatibility id, or the placeholders. */
export interface McpBuildConstants {
  distHash: string;
  compatibilityId: string;
}

function runningBuildFrom({ distHash, compatibilityId }: McpBuildConstants) {
  return /^[a-f0-9]{64}$/.test(distHash)
    ? {
        version: APP_VERSION,
        distHash,
        buildId: `${APP_VERSION}:${distHash}`,
        compatibilityId,
        schemaVersion: LATEST_SCHEMA_VERSION,
      }
    : undefined;
}
type RunningBuild = ReturnType<typeof runningBuildFrom>;

function restartStatusReader(runningBuild: RunningBuild): () => McpRestartStatus {
  const launcher = readLauncherIdentity();
  if (!launcher) return () => getMcpRestartStatus(repositoryRoot, runningBuild);
  const launcherUpdated = createLauncherUpdateCheck(launcher);
  return () => supervisedRestartStatus(getMcpRestartStatus(repositoryRoot, runningBuild), launcher, launcherUpdated());
}

/** The desktop self-test must not migrate, back up or write the user's database: no store is opened and every tool answers this startup failure. */
async function startSelfTestServer(): Promise<void> {
  // One line on stderr (stdout stays protocol-only), so a leaked variable is visible in the Agent's MCP log.
  console.error(`Work Intelligence MCP self-test mode (${MCP_SELFTEST_ENVIRONMENT}=1): no database is opened.`);
  const server = createWorkIntelligenceMcpServer(null, APP_VERSION, LATEST_SCHEMA_VERSION, {
    code: "SELFTEST_NO_DATABASE",
    message: "The desktop self-test does not open the database.",
  });
  await server.connect(new StdioServerTransport());
}

async function startMcpServer(runningBuild: RunningBuild): Promise<void> {
  const storeAccess = new McpStoreAccess(
    () => {
      const store = new WorkIntelligenceStore(databasePath, {
        backup: backupOptionsFromEnvironment(databasePath),
        // An Agent waits for this start-up and later calls open again, so another process's upgrade is not waited out.
        migrationLockTimeoutMs: MIGRATION_LOCK_BUSY_TIMEOUT_MS,
      });
      store.startProjectionSweep();
      return store;
    },
    {
      onFailure: (failure) =>
        console.error(`Work Intelligence MCP database unavailable (${failure.code}): ${failure.message}`),
    },
  );
  const startupFailure = storeAccess.startupFailure;

  let lease: McpProcessRegistration | undefined;
  try {
    // A standalone bundle has no on-disk build to watch, but the desktop App's runtime still keeps a lease for the connection count.
    if (mcpKeepsLease(STANDALONE, repositoryRoot)) {
      try {
        lease = registerMcpLease(repositoryRoot, runningBuild);
      } catch {
        console.error(PROCESS_TEXT.runtimeStateUnwritable[serverLanguage()]());
      }
      const registration = lease?.registration();
      if (registration && !registration.directoryWritable) {
        const { failure = "unknown", errorCode } = registration;
        console.error(PROCESS_TEXT.leaseUnwritable[serverLanguage()]({ failure, errorCode }));
      }
    }
    const server = createWorkIntelligenceMcpServer(
      storeAccess,
      APP_VERSION,
      LATEST_SCHEMA_VERSION,
      undefined,
      STANDALONE ? undefined : restartStatusReader(runningBuild),
    );
    const transport = new StdioServerTransport();
    // Fail-open: observing the host never blocks or fails the session, and stdout stays protocol-only.
    new AgentObservationRecorder({
      directory: configDirectory(),
      serverVersion: APP_VERSION,
      ...(lease ? { lease: lease.registration } : {}),
      onError: () => console.error(PROCESS_TEXT.observationUnwritable[serverLanguage()]()),
    }).attach(server, transport);
    await server.connect(transport);
    if (!startupFailure) {
      console.error(
        `Work Intelligence MCP server ${APP_VERSION} (schema ${LATEST_SCHEMA_VERSION}) connected using ${databasePath}`,
      );
    }
  } catch (error) {
    console.error(PROCESS_TEXT.transportFailed[serverLanguage()]());
    storeAccess.close();
    process.exitCode = 1;
  }
}

export async function main(build: McpBuildConstants): Promise<void> {
  await (process.env[MCP_SELFTEST_ENVIRONMENT] === "1"
    ? startSelfTestServer()
    : startMcpServer(runningBuildFrom(build)));
}
