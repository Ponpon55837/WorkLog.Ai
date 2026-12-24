import type { UserServiceState } from "@work-intelligence/core";
import type { TextTable } from "./text-table.js";

/** Which path a refused Windows task value came from. */
export type TaskFieldName =
  "node" | "runner" | "repository" | "database" | "backups" | "packageManager" | "log" | "adjacent";

const TASK_FIELDS_ZH: Record<TaskFieldName, string> = {
  node: "Node.js 路徑",
  runner: "service runner 路徑",
  repository: "repo 路徑",
  database: "資料庫路徑",
  backups: "備份資料夾",
  packageManager: "pnpm 路徑",
  log: "日誌路徑",
  adjacent: "相鄰兩個路徑",
};

const TASK_FIELDS_EN: Record<TaskFieldName, string> = {
  node: "Node.js path",
  runner: "service runner path",
  repository: "repo path",
  database: "database path",
  backups: "backup folder",
  packageManager: "pnpm path",
  log: "log path",
  adjacent: "two adjacent paths",
};

const STATES_ZH: Record<UserServiceState, string> = {
  running: "執行中",
  stopped: "已安裝，未執行",
  invalid: "已安裝，但服務設定無法載入；請執行 pnpm service:install 重新寫入",
  not_installed: "尚未安裝",
  unavailable: "無法判定",
  unsupported: "此平台不支援",
};

const STATES_EN: Record<UserServiceState, string> = {
  running: "Running",
  stopped: "Installed, not running",
  invalid: "Installed, but the service configuration cannot be loaded; run pnpm service:install to write it again",
  not_installed: "Not installed",
  unavailable: "Cannot be determined",
  unsupported: "Not supported on this platform",
};

export const USER_SERVICE_TEXT = {
  noPackageManager: {
    "zh-TW": () => "找不到 pnpm 的絕對路徑；請在已安裝 pnpm 的終端機執行 service:install。",
    "en-US": () =>
      "The absolute path of pnpm was not found; run service:install in a terminal where pnpm is installed.",
  },
  systemdWorkingDirectory: {
    "zh-TW": (value: string) =>
      `無法為 systemd 寫入工作目錄：路徑含換行、開頭或結尾有空白，或以反斜線結尾（${value}）。請把 checkout 移到一般路徑後再安裝。`,
    "en-US": (value: string) =>
      `Cannot write the working directory for systemd: the path has a line break, has a space at the start or end, or ends with a backslash (${value}). Move the checkout to an ordinary path, then install.`,
  },
  systemdExecutable: {
    "zh-TW": (value: string) =>
      `無法為 systemd 寫入 Node 路徑：systemd 不接受執行檔路徑含引號、反斜線或控制字元（${value}）。請改用一般路徑下的 Node 後再安裝。`,
    "en-US": (value: string) =>
      `Cannot write the Node path for systemd: systemd does not accept an executable path with quotes, backslashes or control characters (${value}). Use a Node at an ordinary path, then install.`,
  },
  systemdArgument: {
    "zh-TW": (value: string) => `無法為 systemd 寫入服務參數：路徑不能含換行（${value}）。`,
    "en-US": (value: string) =>
      `Cannot write the service argument for systemd: a path cannot contain a line break (${value}).`,
  },
  taskRefused: {
    "zh-TW": (field: TaskFieldName, reason: string, value: string, advice: string) =>
      `無法為 Windows 工作排程器寫入服務設定：${TASK_FIELDS_ZH[field]}${reason}（${value}）。${advice}`,
    "en-US": (field: TaskFieldName, reason: string, value: string, advice: string) =>
      `Cannot write the service configuration for Windows Task Scheduler: the ${TASK_FIELDS_EN[field]} ${reason} (${value}). ${advice}`,
  },
  taskUnrepresentable: {
    "zh-TW": (code: string) => `含有 ${code}，工作排程器的設定檔（XML）無法表示`,
    "en-US": (code: string) => `contains ${code}, which the Task Scheduler configuration file (XML) cannot represent`,
  },
  taskUnrepresentableAdvice: {
    "zh-TW": () => "請改用名稱不含控制字元或無效 Unicode 字元的資料夾。",
    "en-US": () => "Use a folder whose name has no control characters or invalid Unicode characters.",
  },
  taskArgumentReplaced: {
    "zh-TW": (token: string) => `中的 ${token} 在工作以參數啟動時會被工作排程器替換，沒有跳脫寫法`,
    "en-US": (token: string) =>
      `has ${token}, which Task Scheduler replaces when the task is started with parameters, and there is no way to escape it`,
  },
  taskArgumentMaybe: {
    "zh-TW": (token: string) => `中的 ${token} 可能被工作排程器當成參數變數（文件沒有寫明接受哪些寫法），沒有跳脫寫法`,
    "en-US": (token: string) =>
      `has ${token}, which Task Scheduler may treat as a parameter variable (which spellings it accepts is not documented), and there is no way to escape it`,
  },
  taskArgumentAdvice: {
    "zh-TW": () => "請把 repo 或資料搬到名稱不含這段文字的資料夾後再安裝。",
    "en-US": () => "Move the repo or data to a folder whose name does not contain this text, then install.",
  },
  taskPercent: {
    "zh-TW": (segment: string) => `中的 ${segment} 會被當成環境變數展開，沒有跳脫寫法`,
    "en-US": (segment: string) =>
      `has ${segment}, which would be expanded as an environment variable, and there is no way to escape it`,
  },
  taskPercentAdvice: {
    "zh-TW": () => "請把 repo 或資料搬到名稱不含成對 % 的資料夾後再安裝。",
    "en-US": () => "Move the repo or data to a folder whose name has no paired %, then install.",
  },
  nodeProblem: {
    "zh-TW": (executable: string, version: string | null, range: string, installCommand: string) =>
      `登入啟動服務使用的 Node.js（${executable}）${version === null ? "無法執行" : `是 ${version}`}，需要 Node.js ${range}；服務會在啟動時停止。請在符合的 Node.js 終端機重新執行 ${installCommand}。`,
    "en-US": (executable: string, version: string | null, range: string, installCommand: string) =>
      `The Node.js used by the login service (${executable}) ${version === null ? "cannot run" : `is ${version}`}, but Node.js ${range} is required; the service stops when it starts. Run ${installCommand} again in a terminal with a matching Node.js.`,
  },
  noUserId: {
    "zh-TW": () => "無法取得目前 Windows 使用者的 SID；服務尚未安裝。",
    "en-US": () => "Could not get the SID of the current Windows user; the service was not installed.",
  },
  unsupportedPlatform: {
    "zh-TW": () => "開機自動啟動目前支援 macOS、Windows 與 Linux。",
    "en-US": () => "Start at login is currently supported on macOS, Windows and Linux.",
  },
  memoryDatabase: {
    "zh-TW": () => "登入啟動服務需要持久資料庫路徑，不能使用 WORK_INTELLIGENCE_DB=:memory:。",
    "en-US": () => "The login service needs a persistent database path; WORK_INTELLIGENCE_DB=:memory: cannot be used.",
  },
  preview: {
    "zh-TW": (plan: PreviewFields, files: string) =>
      [
        `服務管理器：${plan.manager}`,
        "執行命令：node scripts/start.mjs（正式模式，由 service runner 啟動）",
        `專案目錄：${plan.repositoryRoot}`,
        `資料庫：${plan.databasePath}`,
        `備份目錄：${plan.backupDirectory}`,
        `日誌：${plan.logPath}`,
        `確認後建立的資料夾：${plan.directories.join("、")}`,
        "此操作只為目前使用者設定登入啟動，不需要管理員權限；不會刪除資料庫、備份或日誌。",
        files,
      ].join("\n\n"),
    "en-US": (plan: PreviewFields, files: string) =>
      [
        `Service manager: ${plan.manager}`,
        "Command run: node scripts/start.mjs (production mode, started by the service runner)",
        `Project folder: ${plan.repositoryRoot}`,
        `Database: ${plan.databasePath}`,
        `Backup folder: ${plan.backupDirectory}`,
        `Log: ${plan.logPath}`,
        `Folders created after you confirm: ${plan.directories.join(", ")}`,
        "This only sets up start at login for the current user and needs no administrator rights; it does not delete the database, backups or logs.",
        files,
      ].join("\n\n"),
  },
  willWrite: {
    "zh-TW": (path: string, contents: string) => `將寫入：${path}\n--- ${path} ---\n${contents}\n---`,
    "en-US": (path: string, contents: string) => `Will write: ${path}\n--- ${path} ---\n${contents}\n---`,
  },
  confirmInstall: {
    "zh-TW": () => "確認安裝目前使用者的登入啟動服務？",
    "en-US": () => "Install the login service for the current user?",
  },
  status: {
    "zh-TW": (status: StatusFields) =>
      [
        `服務管理器：${status.manager ?? "無"}`,
        `狀態：${STATES_ZH[status.state]}`,
        `登入時啟動：${status.enabled === null ? "無法判定" : status.enabled ? "是" : "否"}`,
        `資料庫：${status.databasePath}`,
        `備份：${status.backupDirectory}`,
        `日誌：${status.logPath}`,
        ...(status.configPath ? [`服務設定：${status.configPath}`] : []),
      ].join("\n"),
    "en-US": (status: StatusFields) =>
      [
        `Service manager: ${status.manager ?? "none"}`,
        `Status: ${STATES_EN[status.state]}`,
        `Start at login: ${status.enabled === null ? "cannot be determined" : status.enabled ? "yes" : "no"}`,
        `Database: ${status.databasePath}`,
        `Backups: ${status.backupDirectory}`,
        `Log: ${status.logPath}`,
        ...(status.configPath ? [`Service configuration: ${status.configPath}`] : []),
      ].join("\n"),
  },
  statusNode: {
    "zh-TW": (executable: string, version: string | null) => `Node.js：${executable}（${version ?? "無法執行"}）`,
    "en-US": (executable: string, version: string | null) => `Node.js: ${executable} (${version ?? "cannot run"})`,
  },
  statusNotice: {
    "zh-TW": (problem: string) => `注意：${problem}`,
    "en-US": (problem: string) => `Note: ${problem}`,
  },
} satisfies TextTable;

interface PreviewFields {
  manager: string;
  repositoryRoot: string;
  databasePath: string;
  backupDirectory: string;
  logPath: string;
  directories: readonly string[];
}

interface StatusFields {
  manager: string | null;
  state: UserServiceState;
  enabled: boolean | null;
  databasePath: string;
  backupDirectory: string;
  logPath: string;
  configPath: string | null;
}
