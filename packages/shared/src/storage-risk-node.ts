import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import { databaseName, type DatabaseName } from "./database-path.js";
import { allowMigrationFor } from "./storage-policy.js";
import { windowsPowerShell } from "./windows-system-tool.js";
import { classifyStorageRisk, type StorageRiskDeps, type StorageRiskResult } from "./storage-risk.js";

const MAX_OUTPUT_BYTES = 1024 * 1024;

export function runCommand(
  command: string,
  args: readonly string[],
  timeoutMs: number,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const file = command === "powershell.exe" ? windowsPowerShell(environment) : command;
  return new Promise<string>((resolve, reject) => {
    execFile(
      file,
      [...args],
      { timeout: timeoutMs, killSignal: "SIGKILL", windowsHide: true, maxBuffer: MAX_OUTPUT_BYTES, encoding: "utf8" },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

export interface NodeStorageRiskOptions {
  readonly platform?: NodeJS.Platform;
  readonly environment?: NodeJS.ProcessEnv;
  readonly homeDirectory?: string;
}

export function createNodeStorageRiskDeps(options: NodeStorageRiskOptions = {}): StorageRiskDeps {
  const environment = options.environment ?? process.env;
  return {
    platform: options.platform ?? process.platform,
    environment,
    homeDirectory: options.homeDirectory ?? homedir(),
    realpath: (target) => fs.realpath(target),
    lstat: (target) => fs.lstat(target, { bigint: true }),
    readFile: (target) => fs.readFile(target, "utf8"),
    run: (command, args, timeoutMs) => runCommand(command, args, timeoutMs, environment),
  };
}

export function createStorageRiskClassifier(
  options: NodeStorageRiskOptions = {},
): (databasePath: string) => Promise<StorageRiskResult> {
  const deps = createNodeStorageRiskDeps(options);
  return (databasePath) => classifyStorageRisk(databasePath, deps);
}

/**
 * a, what `restoreDatabase` compares its destination with (#666): the name `databasePath` stands for when a database may
 * be upgraded there, else `null`. The name is judged, not the path: a link to nothing is judged where the file would be
 * made. Judged at the call, so a caller asks right before it hands the answer on and never keeps one.
 */
export async function upgradeAllowedAt(
  databasePath: string,
  classify: (databasePath: string) => Promise<Pick<StorageRiskResult, "risk">>,
): Promise<DatabaseName | null> {
  let name: DatabaseName;
  try {
    name = databaseName(databasePath);
  } catch (error) {
    // Links that go round name no file, so there is no place to allow (#666).
    if ((error as { code?: unknown }).code === "ELOOP") return null;
    throw error;
  }
  return allowMigrationFor(true, (await classify(name)).risk) ? name : null;
}
