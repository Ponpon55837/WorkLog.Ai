import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, posix, resolve, win32 } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { SUPPORTED_NODE_RANGE } from "@work-intelligence/shared";
import { databasePathFor } from "@work-intelligence/shared/database-location";
import {
  powerShellSingleQuoted,
  windowsPowerShell,
  windowsSystemTool,
} from "@work-intelligence/shared/windows-system-tool";
import type { UserServiceManager, UserServiceState, UserServiceStatus } from "@work-intelligence/core";
import { processLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import {
  unsupportedNodeMessage,
  UNSUPPORTED_NODE_EXIT_CODE,
} from "../../../plugins/work-intelligence/scripts/node-range.mjs";
import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import { USER_SERVICE_TEXT, type TaskFieldName } from "./user-service-text.js";

/** @internal test-only */
export type UserServicePlatform = "darwin" | "linux" | "win32" | "unsupported";

export interface UserServiceFile {
  path: string;
  contents: string;
}

export interface UserServicePlan {
  platform: Exclude<UserServicePlatform, "unsupported">;
  manager: UserServiceManager;
  serviceName: string;
  serviceTarget: string;
  repositoryRoot: string;
  nodeExecutable: string;
  packageManagerExecutable: string;
  configPath: string;
  dataDirectory: string;
  databasePath: string;
  backupDirectory: string;
  logPath: string;
  directories: string[];
  files: UserServiceFile[];
}

/** The Node.js an installed service's configuration names: the service runs on it, not on the shell's Node.js. */
export interface UserServiceNode {
  executable: string;
  /** Null when the executable no longer runs (moved, or removed by a version manager). */
  version: string | null;
  supported: boolean;
}

export interface UserServiceOptions {
  platform?: UserServicePlatform;
  homeDirectory?: string;
  repositoryRoot?: string;
  environment?: NodeJS.ProcessEnv;
  nodeExecutable?: string;
  packageManagerExecutable?: string;
  userId?: string;
  uid?: number;
  configFileExists?: (path: string) => boolean;
  runCommand?: (command: string, args: string[]) => string;
}

type SupportedPlatform = Exclude<UserServicePlatform, "unsupported">;
/** What restart and uninstall act on: the registered service and its config file, never newly generated contents. */
type UserServiceTarget = Pick<
  UserServicePlan,
  "platform" | "serviceName" | "serviceTarget" | "configPath" | "repositoryRoot"
>;
type PathApi = typeof posix | typeof win32;
type RenderServicePlan = Omit<UserServicePlan, "files" | "directories">;

interface ServicePaths {
  platform: UserServicePlatform;
  manager: UserServiceManager | null;
  serviceName: string;
  serviceTarget: string;
  configPath: string | null;
  dataDirectory: string;
  databasePath: string;
  backupDirectory: string;
  logPath: string;
}

type TextOptions = UserServiceOptions & { language: DisplayLanguage };

interface TaskField {
  label: TaskFieldName;
  value: string;
}

interface StoragePaths {
  dataDirectory: string;
  databasePath: string;
  backupDirectory: string;
}

const SERVICE_NAME = "Work Intelligence";
const LAUNCHD_LABEL = "ai.workintelligence.server";
const LINUX_UNIT_NAME = "work-intelligence.service";
export const WINDOWS_TASK_NAME = "Work Intelligence";
const WINDOWS_TASK_PATH = "\\";
const ROOT_DIRECTORY = fileURLToPath(new URL("../../../", import.meta.url));
const RUNNER_RELATIVE_PATH = "scripts/service-runner.mjs";
const execFileAsync = promisify(execFile);

function pathApi(platform: UserServicePlatform): PathApi {
  return platform === "win32" ? win32 : posix;
}

function platformFromValue(platform: NodeJS.Platform | undefined): UserServicePlatform {
  if (platform === "darwin" || platform === "linux" || platform === "win32") return platform;
  return "unsupported";
}

function defaultHomeDirectory(platform: UserServicePlatform, environment: NodeJS.ProcessEnv): string {
  if (platform === "win32") {
    const driveHome =
      environment.HOMEDRIVE && environment.HOMEPATH ? environment.HOMEDRIVE + environment.HOMEPATH : undefined;
    return environment.USERPROFILE ?? driveHome ?? homedir();
  }
  return environment.HOME ?? homedir();
}

function isAbsoluteForPlatform(value: string | undefined, platform: UserServicePlatform): value is string {
  return Boolean(value && pathApi(platform).isAbsolute(value));
}

function configuredStoragePaths(
  platform: UserServicePlatform,
  repositoryRoot: string,
  environment: NodeJS.ProcessEnv,
  homeDirectory: string,
): StoragePaths {
  const path = pathApi(platform);
  const databasePath = databasePathFor(repositoryRoot, {
    environment,
    home: homeDirectory,
    platform: platform === "win32" ? "win32" : "linux",
  });
  const configuredBackupDirectory = environment.WORK_INTELLIGENCE_BACKUP_DIR?.trim();
  const backupDirectory = configuredBackupDirectory
    ? path.resolve(path.dirname(databasePath), configuredBackupDirectory)
    : path.join(path.dirname(databasePath), "backups");
  return { dataDirectory: path.dirname(databasePath), databasePath, backupDirectory };
}

function resolveServicePaths(options: UserServiceOptions = {}): ServicePaths {
  const environment = options.environment ?? process.env;
  const platform = options.platform ?? platformFromValue(process.platform);
  const path = pathApi(platform);
  const homeDirectory = options.homeDirectory ?? defaultHomeDirectory(platform, environment);
  const repositoryRoot = options.repositoryRoot ?? ROOT_DIRECTORY;
  const storage = configuredStoragePaths(platform, repositoryRoot, environment, homeDirectory);
  const manager =
    platform === "darwin"
      ? "LaunchAgent"
      : platform === "linux"
        ? "systemd --user"
        : platform === "win32"
          ? "Task Scheduler"
          : null;

  if (platform === "darwin") {
    const serviceName = LAUNCHD_LABEL;
    return {
      platform,
      manager,
      serviceName,
      serviceTarget: `gui/${options.uid ?? process.getuid?.() ?? 501}/${serviceName}`,
      configPath: path.join(homeDirectory, "Library", "LaunchAgents", `${serviceName}.plist`),
      ...storage,
      logPath: path.join(homeDirectory, "Library", "Logs", "Work Intelligence", "server.log"),
    };
  }

  if (platform === "linux") {
    const stateRoot = isAbsoluteForPlatform(environment.XDG_STATE_HOME, platform)
      ? environment.XDG_STATE_HOME
      : path.join(homeDirectory, ".local", "state");
    const configRoot = isAbsoluteForPlatform(environment.XDG_CONFIG_HOME, platform)
      ? environment.XDG_CONFIG_HOME
      : path.join(homeDirectory, ".config");
    const serviceName = LINUX_UNIT_NAME;
    return {
      platform,
      manager,
      serviceName,
      serviceTarget: serviceName,
      configPath: path.join(configRoot, "systemd", "user", serviceName),
      ...storage,
      logPath: path.join(stateRoot, "work-intelligence", "logs", "server.log"),
    };
  }

  if (platform === "win32") {
    const localAppData = isAbsoluteForPlatform(environment.LOCALAPPDATA, platform)
      ? environment.LOCALAPPDATA
      : path.join(homeDirectory, "AppData", "Local");
    const appDataDirectory = path.join(localAppData, "Work Intelligence");
    const serviceDirectory = path.join(appDataDirectory, "service");
    return {
      platform,
      manager,
      serviceName: WINDOWS_TASK_NAME,
      serviceTarget: `${WINDOWS_TASK_PATH}${WINDOWS_TASK_NAME}`,
      configPath: path.join(serviceDirectory, "work-intelligence.task.xml"),
      ...storage,
      logPath: path.join(appDataDirectory, "logs", "server.log"),
    };
  }

  return {
    platform,
    manager,
    serviceName: SERVICE_NAME,
    serviceTarget: "",
    configPath: null,
    ...storage,
    logPath: path.join(homeDirectory, ".work-intelligence", "logs", "server.log"),
  };
}

function findPackageManagerExecutable(
  platform: SupportedPlatform,
  environment: NodeJS.ProcessEnv,
  language: DisplayLanguage,
): string {
  const path = pathApi(platform);
  const entries = (environment.PATH ?? "").split(
    platform === process.platform ? delimiter : platform === "win32" ? ";" : ":",
  );
  const candidates = platform === "win32" ? ["pnpm.cmd", "pnpm.exe", "pnpm.bat", "pnpm"] : ["pnpm"];
  for (const entry of entries) {
    if (!entry) continue;
    for (const candidate of candidates) {
      const executable = path.resolve(entry, candidate);
      if (platform === process.platform && existsSync(executable)) return executable;
    }
  }
  throw new Error(USER_SERVICE_TEXT.noPackageManager[language]());
}

/**
 * Git for Windows puts coreutils (GNU whoami.exe) ahead of System32 in PATH, so every Windows tool is started from its
 * absolute System32 path.
 */
function resolveWindowsSystemCommand(command: string): string {
  return command === "powershell.exe" ? windowsPowerShell() : windowsSystemTool(command);
}

function runSystemCommand(command: string, args: string[]): string {
  const executable = process.platform === "win32" ? resolveWindowsSystemCommand(command) : command;
  return execFileSync(executable, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

async function runSystemCommandAsync(command: string, args: string[]): Promise<string> {
  const executable = process.platform === "win32" ? resolveWindowsSystemCommand(command) : command;
  const { stdout } = await execFileAsync(executable, args, { encoding: "utf8", windowsHide: true, timeout: 10_000 });
  return stdout;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function quoteWindowsArgument(value: string): string {
  if (value.length > 0 && !/[\s"]/.test(value)) return value;
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
}

/**
 * systemd reads each field differently, so each has its own writer. Paths a field cannot represent are refused before any
 * file is written. `$` is replaced with a function: in a replacement string "$$" means a single "$".
 */
function systemdWorkingDirectory(value: string, language: DisplayLanguage): string {
  // Not unquoted by systemd: a quoted value is read as a relative path and the unit fails to load. systemd trims only
  // ASCII whitespace (space, tab, CR, LF), so other Unicode spaces at either end are kept and allowed.
  if (/[\r\n]/.test(value) || /^[ \t]|[ \t]$/.test(value) || value.endsWith("\\")) {
    throw new Error(USER_SERVICE_TEXT.systemdWorkingDirectory[language](JSON.stringify(value)));
  }
  return value.replaceAll("%", "%%");
}

function systemdExecutable(value: string, language: DisplayLanguage): string {
  // The executable is not variable-expanded, so "$" stays single; systemd rejects quotes, backslashes and control characters in it.
  if (/["'\\\p{Cc}]/u.test(value)) {
    throw new Error(USER_SERVICE_TEXT.systemdExecutable[language](JSON.stringify(value)));
  }
  return `"${value.replaceAll("%", "%%")}"`;
}

function systemdArgument(value: string, language: DisplayLanguage): string {
  if (/[\r\n]/.test(value)) {
    throw new Error(USER_SERVICE_TEXT.systemdArgument[language](JSON.stringify(value)));
  }
  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("%", "%%")
    .replaceAll("$", () => "$$");
  return `"${escaped}"`;
}

function renderLaunchAgent(plan: RenderServicePlan, runnerPath: string): string {
  const argumentsList = [
    plan.nodeExecutable,
    runnerPath,
    plan.repositoryRoot,
    plan.databasePath,
    plan.backupDirectory,
    plan.packageManagerExecutable,
    plan.logPath,
  ];
  const argumentsXml = argumentsList.map((argument) => `      <string>${escapeXml(argument)}</string>`).join("\n");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${escapeXml(plan.serviceName)}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    argumentsXml,
    "  </array>",
    "  <key>WorkingDirectory</key>",
    `  <string>${escapeXml(plan.repositoryRoot)}</string>`,
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <true/>",
    "  <key>StandardOutPath</key>",
    `  <string>${escapeXml(plan.logPath)}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${escapeXml(plan.logPath)}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

function renderSystemdUnit(plan: RenderServicePlan, runnerPath: string, language: DisplayLanguage): string {
  const argumentsList = [
    runnerPath,
    plan.repositoryRoot,
    plan.databasePath,
    plan.backupDirectory,
    plan.packageManagerExecutable,
    plan.logPath,
  ];
  const workingDirectory = systemdWorkingDirectory(plan.repositoryRoot, language);
  const command = [
    systemdExecutable(plan.nodeExecutable, language),
    ...argumentsList.map((argument) => systemdArgument(argument, language)),
  ].join(" ");
  return [
    "[Unit]",
    "Description=Work Intelligence local server",
    "After=default.target",
    "",
    "[Service]",
    "Type=simple",
    `WorkingDirectory=${workingDirectory}`,
    `ExecStart=${command}`,
    "Restart=on-failure",
    "RestartSec=5",
    // The Node.js gate's refusal is permanent: restarting every 5 seconds only fills server.log until the user reinstalls.
    `RestartPreventExitStatus=${UNSUPPORTED_NODE_EXIT_CODE}`,
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

/**
 * Task Scheduler expands `%NAME%` in an Exec action's Arguments and WorkingDirectory when the task starts, and replaces
 * `$(Arg0)`…`$(Arg32)` there when the task is started with parameters (Windows CI saw `schtasks /Run`, which passes
 * none, leave it as written; the logon trigger passes none either, so the same is inferred). Neither has an escape, so a
 * path it could rewrite is refused before any file is written. The final Arguments string is checked because a `%` pair
 * can span two arguments; it holds the repository path, which is also the WorkingDirectory. Two `%` with a `\` or `/`
 * between them are allowed: no environment variable name holds a path separator, so `D:\100%\repo` keeps working.
 * Characters XML 1.0 cannot hold (controls, U+FFFE, U+FFFF, a lone surrogate) are refused too, so no invalid file is
 * written.
 */
function assertTaskSchedulerLiteral(fields: TaskField[], text: string, language: DisplayLanguage): void {
  const refuse = (label: TaskFieldName, value: string, reason: string, advice: string): never => {
    throw new Error(USER_SERVICE_TEXT.taskRefused[language](label, reason, JSON.stringify(value), advice));
  };
  // The shortest path holding the text names its source: the runner path also holds the repository path.
  const fieldOf = (segment: string) =>
    fields
      .filter((field) => field.value.includes(segment))
      .reduce<TaskField | undefined>(
        (shortest, field) => (shortest && shortest.value.length <= field.value.length ? shortest : field),
        undefined,
      ) ?? { label: "adjacent" as const, value: segment };
  // Iterating by code point leaves a lone surrogate as its own one-unit string; a valid pair is one code point.
  const unrepresentable = [...text].find(
    (char) => char <= "\u001f" || char === "\ufffe" || char === "\uffff" || /\p{Cs}/u.test(char),
  );
  if (unrepresentable !== undefined) {
    const field = fieldOf(unrepresentable);
    const code = `U+${unrepresentable.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`;
    refuse(
      field.label,
      field.value,
      USER_SERVICE_TEXT.taskUnrepresentable[language](code),
      USER_SERVICE_TEXT.taskUnrepresentableAdvice[language](),
    );
  }
  // Only `$(Arg0)`…`$(Arg32)` are documented. Windows CI saw `$(ARG0)` kept, but which other spellings Task Scheduler
  // accepts is not documented, so other letter cases and spacing are refused too, with a message that says only "may".
  const argument = /\$\(\s*arg\s*\d*\s*\)/i.exec(text);
  if (argument) {
    const field = fieldOf(argument[0]);
    refuse(
      field.label,
      field.value,
      /^\$\(Arg([0-9]|[12][0-9]|3[0-2])\)$/.test(argument[0])
        ? USER_SERVICE_TEXT.taskArgumentReplaced[language](argument[0])
        : USER_SERVICE_TEXT.taskArgumentMaybe[language](argument[0]),
      USER_SERVICE_TEXT.taskArgumentAdvice[language](),
    );
  }
  let previous = text.indexOf("%");
  while (previous !== -1) {
    const next = text.indexOf("%", previous + 1);
    if (next === -1) break;
    const segment = text.slice(previous, next + 1);
    if (!/[\\/]/.test(segment)) {
      const field = fieldOf(segment);
      refuse(
        field.label,
        field.value,
        USER_SERVICE_TEXT.taskPercent[language](segment),
        USER_SERVICE_TEXT.taskPercentAdvice[language](),
      );
    }
    previous = next;
  }
}

function renderWindowsTask(
  plan: RenderServicePlan,
  runnerPath: string,
  userId: string,
  language: DisplayLanguage,
): string {
  // A console app started at logon gets a visible window that stops the server when closed; conhost --headless hides it.
  const fields: TaskField[] = [
    { label: "node", value: plan.nodeExecutable },
    { label: "runner", value: runnerPath },
    { label: "repository", value: plan.repositoryRoot },
    { label: "database", value: plan.databasePath },
    { label: "backups", value: plan.backupDirectory },
    { label: "packageManager", value: plan.packageManagerExecutable },
    { label: "log", value: plan.logPath },
  ];
  const argumentsXml = ["--headless", ...fields.map((field) => field.value)].map(quoteWindowsArgument).join(" ");
  assertTaskSchedulerLiteral(fields, argumentsXml, language);
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    "  <RegistrationInfo>",
    `    <URI>${escapeXml(plan.serviceTarget)}</URI>`,
    "    <Description>Work Intelligence local server for the current user.</Description>",
    "  </RegistrationInfo>",
    "  <Triggers>",
    "    <LogonTrigger>",
    "      <Enabled>true</Enabled>",
    `      <UserId>${escapeXml(userId)}</UserId>`,
    "    </LogonTrigger>",
    "  </Triggers>",
    "  <Principals>",
    '    <Principal id="Author">',
    `      <UserId>${escapeXml(userId)}</UserId>`,
    "      <LogonType>InteractiveToken</LogonType>",
    "      <RunLevel>LeastPrivilege</RunLevel>",
    "    </Principal>",
    "  </Principals>",
    "  <Settings>",
    "    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "    <StartWhenAvailable>true</StartWhenAvailable>",
    "    <Enabled>true</Enabled>",
    "    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
    "  </Settings>",
    '  <Actions Context="Author">',
    "    <Exec>",
    "      <Command>%SystemRoot%\\System32\\conhost.exe</Command>",
    `      <Arguments>${escapeXml(argumentsXml)}</Arguments>`,
    `      <WorkingDirectory>${escapeXml(plan.repositoryRoot)}</WorkingDirectory>`,
    "    </Exec>",
    "  </Actions>",
    "</Task>",
    "",
  ].join("\n");
}

function unescapeXml(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) =>
    name === "amp" ? "&" : name === "lt" ? "<" : name === "gt" ? ">" : name === "quot" ? '"' : "'",
  );
}

/**
 * The Node.js executable a configuration written by buildPlan starts (the first program argument).
 * @internal test-only
 */
export function configuredNodeExecutable(platform: SupportedPlatform, contents: string): string | undefined {
  if (platform === "darwin") {
    const first = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(contents)?.[1];
    return first === undefined ? undefined : unescapeXml(first);
  }
  if (platform === "linux") {
    // As systemd reads the executable: quoted, `%%` for `%`, and never variable-expanded, so `$` stays as written.
    // Units from 1.7.30 and earlier escaped it as an argument; their backslash escapes are undone the same way.
    const first = /^ExecStart="((?:[^"\\]|\\.)*)"/m.exec(contents)?.[1];
    return first?.replace(/\\(.)|%%/g, (match: string, escaped?: string) => escaped ?? match[0]!);
  }
  // After conhost's --headless; a Windows path cannot contain a double quote, so quoteWindowsArgument only wraps it.
  const line = /<Arguments>([^<]*)<\/Arguments>/.exec(contents)?.[1];
  const node = line === undefined ? undefined : /^--headless\s+(?:"([^"]*)"|(\S+))/.exec(unescapeXml(line));
  return node ? (node[1] ?? node[2]) : undefined;
}

function runExecutable(executable: string, args: string[]): string {
  return execFileSync(executable, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 10_000,
    windowsHide: true,
  });
}

/**
 * The Node.js an installed service starts, read from its configuration and asked for `--version`. Installation pins
 * process.execPath, so a service installed on an older Node.js keeps it after the checkout moves on; undefined when no
 * configuration is installed or it names no executable. The judgment is the one every entry point makes.
 */
export function readUserServiceNode(options: UserServiceOptions = {}): UserServiceNode | undefined {
  const paths = resolveServicePaths(options);
  if (paths.platform === "unsupported" || !paths.configPath) return undefined;
  let contents: string;
  try {
    const bytes = readFileSync(paths.configPath);
    // A Windows task file is UTF-16LE with a BOM (installUserService).
    contents = bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.subarray(2).toString("utf16le") : bytes.toString("utf8");
  } catch {
    return undefined;
  }
  const executable = configuredNodeExecutable(paths.platform, contents);
  if (!executable) return undefined;
  let output = "";
  try {
    output = (options.runCommand ?? runExecutable)(executable, ["--version"]);
  } catch {
    // A moved or removed executable reports no version.
  }
  const version = /^v?(\d+\.\d+\.\d+\S*)/.exec(output.trim())?.[1] ?? null;
  return {
    executable,
    version,
    supported:
      version !== null && unsupportedNodeMessage(SUPPORTED_NODE_RANGE, version, processLanguage()) === undefined,
  };
}

/** What to tell the user about the Node.js a service runs on, or undefined when it is in range. */
export function userServiceNodeProblem(
  node: UserServiceNode | undefined,
  installCommand: string,
  language: DisplayLanguage,
): string | undefined {
  if (!node || node.supported) return undefined;
  return USER_SERVICE_TEXT.nodeProblem[language](node.executable, node.version, SUPPORTED_NODE_RANGE, installCommand);
}

function resolveCurrentUserId(platform: SupportedPlatform, options: TextOptions): string {
  if (options.userId) return options.userId;
  if (platform !== "win32") return String(process.getuid?.() ?? 0);
  const output = (options.runCommand ?? runSystemCommand)("whoami.exe", ["/user", "/fo", "csv", "/nh"]);
  const userId = output.match(/S-1-[0-9-]+/)?.[0];
  if (!userId) throw new Error(USER_SERVICE_TEXT.noUserId[options.language]());
  return userId;
}

function supportedServicePaths(
  options: TextOptions,
): ServicePaths & { platform: SupportedPlatform; manager: UserServiceManager; configPath: string } {
  const paths = resolveServicePaths(options);
  if (paths.platform === "unsupported" || !paths.manager || !paths.configPath) {
    throw new Error(USER_SERVICE_TEXT.unsupportedPlatform[options.language]());
  }
  return { ...paths, platform: paths.platform, manager: paths.manager, configPath: paths.configPath };
}

function buildPlan(options: TextOptions): UserServicePlan {
  const { language } = options;
  const paths = supportedServicePaths(options);
  const environment = options.environment ?? process.env;
  const path = pathApi(paths.platform);
  const repositoryRoot = options.repositoryRoot ?? resolve(ROOT_DIRECTORY);
  if (paths.databasePath === ":memory:") {
    throw new Error(USER_SERVICE_TEXT.memoryDatabase[language]());
  }
  const nodeExecutable = options.nodeExecutable ?? process.execPath;
  const packageManagerExecutable =
    options.packageManagerExecutable ?? findPackageManagerExecutable(paths.platform, environment, language);
  const basePlan = {
    platform: paths.platform,
    manager: paths.manager,
    serviceName: paths.serviceName,
    serviceTarget: paths.serviceTarget,
    repositoryRoot,
    nodeExecutable,
    packageManagerExecutable,
    configPath: paths.configPath,
    dataDirectory: paths.dataDirectory,
    databasePath: paths.databasePath,
    backupDirectory: paths.backupDirectory,
    logPath: paths.logPath,
  } satisfies RenderServicePlan;
  const runnerPath = path.join(repositoryRoot, RUNNER_RELATIVE_PATH);
  const contents =
    paths.platform === "darwin"
      ? renderLaunchAgent(basePlan, runnerPath)
      : paths.platform === "linux"
        ? renderSystemdUnit(basePlan, runnerPath, language)
        : renderWindowsTask(basePlan, runnerPath, resolveCurrentUserId(paths.platform, options), language);
  const directories = [
    ...new Set([
      path.dirname(paths.configPath),
      path.dirname(paths.databasePath),
      paths.backupDirectory,
      path.dirname(paths.logPath),
    ]),
  ];
  return { ...basePlan, directories, files: [{ path: paths.configPath, contents }] };
}

function findWindowsRunnerProcesses(
  plan: UserServiceTarget,
  runCommand: (command: string, args: string[]) => string,
): string[] {
  const runnerPath = powerShellSingleQuoted(win32.join(plan.repositoryRoot, RUNNER_RELATIVE_PATH).toLowerCase());
  const output = runCommand("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.ToLowerInvariant().Contains(${runnerPath}) } | ForEach-Object { $_.ProcessId }`,
  ]);
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^\d+$/.test(line));
}

/** schtasks /End only stops the task's own conhost, so the runner trees are ended too or the old server keeps the port. */
function stopWindowsTask(plan: UserServiceTarget, runCommand: (command: string, args: string[]) => string): void {
  try {
    runCommand("schtasks.exe", ["/End", "/TN", plan.serviceTarget]);
  } catch {
    // A first installation has no scheduled task to stop.
  }
  let processIds: string[] = [];
  try {
    processIds = findWindowsRunnerProcesses(plan, runCommand);
  } catch {
    // Without the process list there is nothing more to stop; a busy port is then reported in the service log.
  }
  for (const processId of processIds) {
    try {
      runCommand("taskkill.exe", ["/PID", processId, "/T", "/F"]);
    } catch {
      // The runner may have exited on its own after the task ended.
    }
  }
}

function managerCommand(plan: UserServicePlan, runCommand: (command: string, args: string[]) => string): void {
  if (plan.platform === "darwin") {
    try {
      runCommand("launchctl", ["bootout", plan.serviceTarget]);
    } catch {
      // A first installation has nothing to unload.
    }
    const domain = plan.serviceTarget.slice(0, plan.serviceTarget.lastIndexOf("/"));
    runCommand("launchctl", ["bootstrap", domain, plan.configPath]);
    runCommand("launchctl", ["kickstart", "-k", plan.serviceTarget]);
    return;
  }
  if (plan.platform === "linux") {
    try {
      runCommand("systemctl", ["--user", "disable", "--now", plan.serviceName]);
    } catch {
      // A first installation has nothing to disable.
    }
    runCommand("systemctl", ["--user", "daemon-reload"]);
    runCommand("systemctl", ["--user", "enable", "--now", plan.serviceName]);
    return;
  }

  stopWindowsTask(plan, runCommand);
  runCommand("schtasks.exe", ["/Create", "/TN", plan.serviceTarget, "/XML", plan.configPath, "/F"]);
  runCommand("schtasks.exe", ["/Run", "/TN", plan.serviceTarget]);
}

function parseKeyValues(output: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of output.split(/\r?\n/)) {
    const separator = line.indexOf("=");
    if (separator > 0) values[line.slice(0, separator)] = line.slice(separator + 1).trim();
  }
  return values;
}

function serviceState(
  supported: boolean,
  installed: boolean,
  running: boolean | null,
  unavailable: boolean,
  unloadable = false,
): UserServiceState {
  if (!supported) return "unsupported";
  if (running === true) return "running";
  if (unavailable) return "unavailable";
  if (unloadable) return "invalid";
  return installed ? "stopped" : "not_installed";
}

export function createUserServicePlan(options: TextOptions): UserServicePlan {
  return buildPlan(options);
}

/** Resolves the registered service without generating its config, so a path the writer refuses can still be removed. */
export function resolveUserServiceTarget(options: TextOptions): UserServiceTarget {
  const paths = supportedServicePaths(options);
  return {
    platform: paths.platform,
    serviceName: paths.serviceName,
    serviceTarget: paths.serviceTarget,
    configPath: paths.configPath,
    repositoryRoot: options.repositoryRoot ?? resolve(ROOT_DIRECTORY),
  };
}

/** @internal test-only */
export function formatUserServicePreview(plan: UserServicePlan, language: DisplayLanguage): string {
  const files = plan.files
    .map((file) => USER_SERVICE_TEXT.willWrite[language](file.path, file.contents.trimEnd()))
    .join("\n");
  return USER_SERVICE_TEXT.preview[language](plan, files);
}

export async function installUserServiceWithConfirmation(
  plan: UserServicePlan,
  showPreview: (preview: string) => void,
  confirm: (prompt: string) => Promise<boolean>,
  language: DisplayLanguage,
  runCommand = runSystemCommand,
): Promise<boolean> {
  showPreview(formatUserServicePreview(plan, language));
  if (!(await confirm(USER_SERVICE_TEXT.confirmInstall[language]()))) return false;
  installUserService(plan, runCommand);
  return true;
}

export function formatUserServiceStatus(
  status: UserServiceStatus,
  node: UserServiceNode | undefined,
  language: DisplayLanguage,
): string {
  const problem = userServiceNodeProblem(node, "pnpm service:install", language);
  return [
    USER_SERVICE_TEXT.status[language](status),
    ...(node ? [USER_SERVICE_TEXT.statusNode[language](node.executable, node.version)] : []),
    ...(problem ? [USER_SERVICE_TEXT.statusNotice[language](problem)] : []),
  ].join("\n");
}

export function installUserService(plan: UserServicePlan, runCommand = runSystemCommand): void {
  for (const directory of plan.directories) mkdirSync(directory, { recursive: true, mode: 0o700 });
  for (const file of plan.files) {
    // schtasks /XML only accepts UTF-16 task files: UTF-16LE with a BOM, matching the XML declaration.
    if (plan.platform === "win32")
      writeFileSync(file.path, String.fromCharCode(0xfeff) + file.contents, { encoding: "utf16le", mode: 0o600 });
    else writeFileSync(file.path, file.contents, { encoding: "utf8", mode: 0o600 });
  }
  managerCommand(plan, runCommand);
}

export function restartUserService(plan: UserServiceTarget, runCommand = runSystemCommand): void {
  if (plan.platform === "darwin") {
    runCommand("launchctl", ["kickstart", "-k", plan.serviceTarget]);
    return;
  }
  if (plan.platform === "linux") {
    runCommand("systemctl", ["--user", "restart", plan.serviceName]);
    return;
  }
  stopWindowsTask(plan, runCommand);
  runCommand("schtasks.exe", ["/Run", "/TN", plan.serviceTarget]);
}

export function uninstallUserService(plan: UserServiceTarget, runCommand = runSystemCommand): void {
  if (plan.platform === "darwin") {
    try {
      runCommand("launchctl", ["bootout", plan.serviceTarget]);
    } catch {
      // The LaunchAgent may already be stopped.
    }
  } else if (plan.platform === "linux") {
    try {
      runCommand("systemctl", ["--user", "disable", "--now", plan.serviceName]);
    } catch {
      // The systemd unit may already be stopped.
    }
  } else {
    stopWindowsTask(plan, runCommand);
    runCommand("schtasks.exe", ["/Delete", "/TN", plan.serviceTarget, "/F"]);
  }
  rmSync(plan.configPath, { force: true });
  if (plan.platform === "linux") runCommand("systemctl", ["--user", "daemon-reload"]);
}

function* inspectUserServiceStatus(
  options: UserServiceOptions,
): Generator<[string, string[]], UserServiceStatus, string> {
  const paths = resolveServicePaths(options);
  const supported = paths.platform !== "unsupported";
  const installedFromFile = paths.configPath ? (options.configFileExists ?? existsSync)(paths.configPath) : false;
  let installed = installedFromFile;
  let enabled: boolean | null = installedFromFile ? true : false;
  let running: boolean | null = installedFromFile ? false : false;
  let unavailable = false;
  let unloadable = false;

  if ((paths.platform === "darwin" || paths.platform === "linux") && !installedFromFile) {
    return {
      supported,
      state: serviceState(supported, false, false, false),
      manager: paths.manager,
      enabled: false,
      running: false,
      configPath: paths.configPath,
      databasePath: paths.databasePath,
      backupDirectory: paths.backupDirectory,
      logPath: paths.logPath,
    };
  }

  try {
    if (paths.platform === "darwin") {
      const output = yield ["launchctl", ["print", paths.serviceTarget]];
      installed = true;
      enabled = true;
      running = /\bstate = running\b|\bpid = \d+/i.test(output);
    } else if (paths.platform === "linux") {
      const output = yield [
        "systemctl",
        [
          "--user",
          "show",
          paths.serviceName,
          "--property=LoadState",
          "--property=ActiveState",
          "--property=UnitFileState",
        ],
      ];
      const values = parseKeyValues(output);
      if (values.LoadState !== "not-found") installed = true;
      // A unit file systemd cannot parse (for example the quoted WorkingDirectory written before 1.7.31) is not a stopped
      // service: restarting it fails until the file is rewritten.
      unloadable = values.LoadState === "bad-setting" || values.LoadState === "error";
      enabled = values.UnitFileState
        ? values.UnitFileState === "enabled" || values.UnitFileState === "enabled-runtime"
        : null;
      running = values.ActiveState ? values.ActiveState === "active" : false;
    } else if (paths.platform === "win32") {
      const output = yield [
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$task = Get-ScheduledTask -TaskName 'Work Intelligence' -TaskPath '\\' -ErrorAction SilentlyContinue; if ($null -eq $task) { '{}' } else { [ordered]@{ state = [string]$task.State; enabled = [bool]$task.Settings.Enabled } | ConvertTo-Json -Compress }",
        ],
      ];
      const task = JSON.parse(output.trim() || "{}") as { state?: string; enabled?: boolean };
      installed = typeof task.state === "string";
      enabled = typeof task.enabled === "boolean" ? task.enabled : installed ? null : false;
      running = task.state ? task.state.toLowerCase() === "running" : installed ? false : false;
    }
  } catch {
    unavailable = true;
    if (!installedFromFile) {
      installed = false;
      enabled = null;
      running = null;
    }
  }

  const state = serviceState(supported, installed, running, unavailable, unloadable);
  return {
    supported,
    state,
    manager: paths.manager,
    enabled,
    running,
    configPath: paths.configPath,
    databasePath: paths.databasePath,
    backupDirectory: paths.backupDirectory,
    logPath: paths.logPath,
  };
}

export function getUserServiceStatus(options: UserServiceOptions = {}): UserServiceStatus {
  const inspection = inspectUserServiceStatus({ ...options, runCommand: undefined });
  const command = inspection.next();
  if (command.done) return command.value;
  try {
    return inspection.next((options.runCommand ?? runSystemCommand)(...command.value)).value as UserServiceStatus;
  } catch (error) {
    return inspection.throw(error).value as UserServiceStatus;
  }
}

export async function getUserServiceStatusAsync(
  options: Omit<UserServiceOptions, "runCommand"> & {
    runCommand?: (command: string, args: string[]) => Promise<string>;
  } = {},
): Promise<UserServiceStatus> {
  const inspection = inspectUserServiceStatus({ ...options, runCommand: undefined });
  const command = inspection.next();
  if (command.done) return command.value;
  try {
    return inspection.next(await (options.runCommand ?? runSystemCommandAsync)(...command.value))
      .value as UserServiceStatus;
  } catch (error) {
    return inspection.throw(error).value as UserServiceStatus;
  }
}
