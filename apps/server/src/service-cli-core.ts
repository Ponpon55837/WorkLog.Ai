import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { SUPPORTED_NODE_RANGE } from "@work-intelligence/shared";
import { unsupportedNodeMessage } from "../../../plugins/work-intelligence/scripts/node-range.mjs";
import { APP_VERSION } from "@work-intelligence/shared/app-version";
import { processLanguage, type DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import { resolveServerPort } from "./server-port.js";
import type { TextTable } from "./text-table.js";
import {
  createUserServicePlan,
  formatUserServiceStatus,
  getUserServiceStatus,
  installUserServiceWithConfirmation,
  readUserServiceNode,
  resolveUserServiceTarget,
  restartUserService,
  uninstallUserService,
  userServiceNodeProblem,
} from "./user-service.js";

/** @internal test-only */
export const TEXT = {
  noTerminal: {
    "zh-TW": () => "目前沒有互動終端，服務設定沒有變更。請在終端機重新執行並確認預覽內容。",
    "en-US": () =>
      "There is no interactive terminal; the service configuration was not changed. Run this again in a terminal and confirm the preview.",
  },
  unsupportedNode: {
    "zh-TW": (version: string, range: string) =>
      `目前的 Node.js ${version} 不在 Work Intelligence 支援的範圍；登入啟動服務會固定使用安裝時的 Node.js，請在 Node.js ${range} 的終端機重新執行 pnpm service:install。沒有寫入設定或建立資料夾。`,
    "en-US": (version: string, range: string) =>
      `The current Node.js ${version} is outside the range Work Intelligence supports; the login service keeps using the Node.js it was installed with, so run pnpm service:install again in a terminal with Node.js ${range}. No configuration was written and no folder was created.`,
  },
  installCancelled: {
    "zh-TW": () => "已取消，沒有寫入設定或建立資料夾。",
    "en-US": () => "Cancelled; no configuration was written and no folder was created.",
  },
  installed: {
    "zh-TW": () => "登入啟動服務已安裝並啟動。",
    "en-US": () => "The login service is installed and started.",
  },
  restartNotInstalled: {
    "zh-TW": () => "目前沒有已安裝的 Work Intelligence 登入啟動服務；請先執行 pnpm service:install。",
    "en-US": () => "No Work Intelligence login service is installed; run pnpm service:install first.",
  },
  restartInvalid: {
    "zh-TW": (path: string) =>
      `服務設定無法被服務管理器載入（Linux 上 1.7.30 以前寫入的設定就是這樣），重新啟動修不好；請執行 pnpm service:install 重新寫入：${path}`,
    "en-US": (path: string) =>
      `The service manager cannot load the service configuration (this is so for configurations written on Linux by 1.7.30 and earlier), and a restart does not fix it; run pnpm service:install to write it again: ${path}`,
  },
  notRestarted: {
    "zh-TW": (problem: string) => `${problem}服務沒有重新啟動。`,
    "en-US": (problem: string) => `${problem} The service was not restarted.`,
  },
  restarted: {
    "zh-TW": (port: number) => `已重新啟動服務，等待 http://127.0.0.1:${port} 回應…`,
    "en-US": (port: number) => `The service was restarted; waiting for http://127.0.0.1:${port} to respond...`,
  },
  running: {
    "zh-TW": (version: string) => `服務已在執行 ${version}。`,
    "en-US": (version: string) => `The service is now running ${version}.`,
  },
  wrongVersion: {
    "zh-TW": (version: string, expected: string, port: number) =>
      `服務回報的版本是 ${version}，不是這個 checkout 的 ${expected}；可能有其他程式占用 port ${port}。`,
    "en-US": (version: string, expected: string, port: number) =>
      `The service reports version ${version}, not this checkout's ${expected}; another program may be using port ${port}.`,
  },
  noResponse: {
    "zh-TW": (path: string) => `30 秒內沒有收到服務回應，請查看日誌：${path}`,
    "en-US": (path: string) => `No response from the service within 30 seconds; check the log: ${path}`,
  },
  uninstallNotInstalled: {
    "zh-TW": () => "目前沒有已安裝的 Work Intelligence 登入啟動服務。",
    "en-US": () => "No Work Intelligence login service is installed.",
  },
  willRemove: {
    "zh-TW": (path: string) => `將停用並移除服務設定：${path}`,
    "en-US": (path: string) => `The service configuration will be disabled and removed: ${path}`,
  },
  keptData: {
    "zh-TW": () => "資料庫、備份與日誌會保留。",
    "en-US": () => "The database, backups and logs are kept.",
  },
  confirmUninstall: {
    "zh-TW": () => "確認移除目前使用者的登入啟動服務？",
    "en-US": () => "Remove the login service for the current user?",
  },
  uninstallCancelled: {
    "zh-TW": () => "已取消，服務設定沒有變更。",
    "en-US": () => "Cancelled; the service configuration was not changed.",
  },
  uninstalled: {
    "zh-TW": () => "登入啟動服務已移除；資料庫、備份與日誌已保留。",
    "en-US": () => "The login service was removed; the database, backups and logs were kept.",
  },
  usage: {
    "zh-TW": () => "用法：pnpm service:install | pnpm service:restart | pnpm service:uninstall | pnpm service:status",
    "en-US": () => "Usage: pnpm service:install | pnpm service:restart | pnpm service:uninstall | pnpm service:status",
  },
  failed: { "zh-TW": () => "服務命令失敗。", "en-US": () => "The service command failed." },
} satisfies TextTable;

async function confirm(prompt: string, language: DisplayLanguage): Promise<boolean> {
  if (!stdin.isTTY || !stdout.isTTY) {
    console.log(TEXT.noTerminal[language]());
    return false;
  }
  const terminal = createInterface({ input: stdin, output: stdout });
  try {
    const answer = await terminal.question(`${prompt} [y/N] `);
    return answer.trim().toLowerCase() === "y" || answer.trim().toLowerCase() === "yes";
  } finally {
    terminal.close();
  }
}

async function install(language: DisplayLanguage): Promise<void> {
  // The service is pinned to this Node.js (process.execPath), so it is checked before the plan creates anything.
  if (unsupportedNodeMessage(SUPPORTED_NODE_RANGE, process.versions.node, language) !== undefined) {
    console.error(TEXT.unsupportedNode[language](process.versions.node, SUPPORTED_NODE_RANGE));
    process.exitCode = 1;
    return;
  }
  const plan = createUserServicePlan({ language });
  const installed = await installUserServiceWithConfirmation(
    plan,
    (preview) => console.log(preview),
    (prompt) => confirm(prompt, language),
    language,
  );
  if (!installed) {
    console.log(TEXT.installCancelled[language]());
    return;
  }
  console.log(TEXT.installed[language]());
  console.log(formatUserServiceStatus(getUserServiceStatus(), readUserServiceNode(), language));
}

async function readServerVersion(port: number): Promise<string | undefined> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
    const body = (await response.json()) as { version?: unknown };
    return typeof body.version === "string" ? body.version : undefined;
  } catch {
    return undefined;
  }
}

async function restart(language: DisplayLanguage): Promise<void> {
  const status = getUserServiceStatus();
  if (status.state === "not_installed") {
    console.log(TEXT.restartNotInstalled[language]());
    process.exitCode = 1;
    return;
  }
  // Restart never rewrites the config, so a config the manager cannot load is sent to install instead of failing there.
  if (status.state === "invalid") {
    console.log(TEXT.restartInvalid[language](String(status.configPath)));
    process.exitCode = 1;
    return;
  }
  // A restart keeps the Node.js the service was installed with; one out of range would only refuse again.
  const nodeProblem = userServiceNodeProblem(readUserServiceNode(), "pnpm service:install", language);
  if (nodeProblem) {
    console.error(TEXT.notRestarted[language](nodeProblem));
    process.exitCode = 1;
    return;
  }
  restartUserService(resolveUserServiceTarget({ language }));
  const port = resolveServerPort();
  console.log(TEXT.restarted[language](port));
  let version: string | undefined;
  for (let attempt = 0; attempt < 30 && version !== APP_VERSION; attempt += 1) {
    await delay(1000);
    version = await readServerVersion(port);
  }
  if (version === APP_VERSION) {
    console.log(TEXT.running[language](APP_VERSION));
    return;
  }
  console.error(
    version ? TEXT.wrongVersion[language](version, APP_VERSION, port) : TEXT.noResponse[language](status.logPath),
  );
  process.exitCode = 1;
}

async function uninstall(language: DisplayLanguage): Promise<void> {
  const target = resolveUserServiceTarget({ language });
  const status = getUserServiceStatus();
  if (status.state === "not_installed") {
    console.log(TEXT.uninstallNotInstalled[language]());
    return;
  }
  console.log(TEXT.willRemove[language](target.configPath));
  console.log(TEXT.keptData[language]());
  if (!(await confirm(TEXT.confirmUninstall[language](), language))) {
    console.log(TEXT.uninstallCancelled[language]());
    return;
  }
  uninstallUserService(target);
  console.log(TEXT.uninstalled[language]());
}

async function runService(command: string | undefined, language: DisplayLanguage): Promise<void> {
  if (command === "status") {
    console.log(formatUserServiceStatus(getUserServiceStatus(), readUserServiceNode(), language));
    return;
  }
  if (command === "install") {
    await install(language);
    return;
  }
  if (command === "restart") {
    await restart(language);
    return;
  }
  if (command === "uninstall") {
    await uninstall(language);
    return;
  }
  console.error(TEXT.usage[language]());
  process.exitCode = 2;
}

/** What `service-cli.ts` runs: `install`, `restart`, `uninstall` or `status` (argv[2]) as a process. */
export async function runServiceProcess(): Promise<void> {
  const language = processLanguage();
  try {
    await runService(process.argv[2], language);
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : TEXT.failed[language]());
    process.exitCode = 1;
  }
}
